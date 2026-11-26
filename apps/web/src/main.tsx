import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { ArrowLeft, FolderOpen, RefreshCw } from 'lucide-react';
import { Button, TooltipProvider } from './components/ui';
import { useNotebookController } from './application/useNotebookController';
import { useCloudDocumentSync } from './application/useCloudDocumentSync';
import { useSharedExecutionSlot } from './application/executionAdmission';
import { usePythonExecution } from './application/usePythonExecution';
import { useLeanExecution } from './application/useLeanExecution';
import {
  PythonCellOutput,
  PythonCellToolbar,
} from './application/PythonCellExecutionPanel';
import {
  LeanCellOutput,
  LeanCellToolbar,
} from './application/LeanCellExecutionPanel';
import { CodeCellEditor } from './application/CodeCellEditor';
import { deriveRuntimeOnboardingModel } from './application/runtimeOnboarding';
import { NotebookWorkspace } from './ui/NotebookWorkspace';
import { BackupControls, type BackupOpenRequest } from './application/BackupControls';
import {
  AgentConnectionControls,
  type AgentOpenRequest,
} from './application/AgentConnectionControls';
import type {
  AuthorizedExecutionTransport,
  ConnectionState,
} from './application/agentClient';
import type { CloudAccountState } from './application/cloudAccountClient';
import {
  CloudAccountControls,
  type CloudDialogTab,
  type CloudOpenRequest,
  type CloudSignOutRequest,
} from './application/CloudAccountControls';
import { DependencyInspector } from './application/DependencyInspector';
import { GlobalSettingsView } from './application/GlobalSettingsView';
import { HelpAboutDialog, type HelpOpenRequest } from './application/HelpAboutDialog';
import { NotebookSettingsView } from './application/NotebookSettingsView';
import { ResearchHomeView } from './application/ResearchHomeView';
import { SigmathShell } from './application/SigmathShell';
import {
  areAppRoutesEqual,
  buildUrlPreservingQueryAndHash,
  formatAppRoute,
  getRouteNotebookId,
  parseAppRoute,
  type AppRoute,
} from './application/navigation';
import './ui/styles/fonts.css';
import './ui/styles/notebook.css';
import './application/mathTypography.css';

const INSPECTOR_PANEL_ID = 'dependency-inspector-panel';

function readInitialRoute(): AppRoute {
  const parsed = parseAppRoute(window.location.pathname);
  if (!parsed.isCanonical) {
    const normalizedUrl = buildUrlPreservingQueryAndHash(
      parsed.route,
      window.location.search,
      window.location.hash,
    );
    window.history.replaceState(null, '', normalizedUrl);
  }
  return parsed.route;
}

function App() {
  const controller = useNotebookController();
  const [route, setRoute] = useState<AppRoute>(readInitialRoute);
  const routeRef = useRef<AppRoute>(route);

  const [inspectorOpen, setInspectorOpen] = useState(false);
  const [agentState, setAgentState] = useState<ConnectionState>({ kind: 'unpaired' });
  const [executionTransport, setExecutionTransport] =
    useState<AuthorizedExecutionTransport | null>(null);
  const [cloudState, setCloudState] = useState<CloudAccountState>({ kind: 'guest' });
  const cloudSync = useCloudDocumentSync({
    notebook: controller.activeNotebook,
    hasUnsavedWork: controller.hasUnsavedWork,
    cloudState,
  });

  const incomingDataEdgeIdsByCell = useMemo(() => {
    const map = new Map<string, string[]>();
    for (const edge of controller.inspector.snapshot.readModel.dataEdges) {
      const existing = map.get(edge.target);
      if (existing) {
        existing.push(edge.id);
      } else {
        map.set(edge.target, [edge.id]);
      }
    }
    return map;
  }, [controller.inspector.snapshot.readModel.dataEdges]);

  const sharedExecutionSlot = useSharedExecutionSlot();

  const pythonExecution = usePythonExecution({
    agentState,
    transport: executionTransport,
    sharedSlot: sharedExecutionSlot,
    activeNotebook: controller.activeNotebook,
    dirty: controller.dirty,
    hasUnsavedWork: controller.hasUnsavedWork,
    cloudLink: cloudSync.link,
    incomingDataEdgeIdsByCell,
  });

  const leanExecution = useLeanExecution({
    agentState,
    transport: executionTransport,
    sharedSlot: sharedExecutionSlot,
    activeNotebook: controller.activeNotebook,
    dirty: controller.dirty,
    hasUnsavedWork: controller.hasUnsavedWork,
    cloudLink: cloudSync.link,
    incomingDataEdgeIdsByCell,
  });

  const runtimeOnboarding = useMemo(
    () =>
      deriveRuntimeOnboardingModel({
        agentState,
        pythonHostStatus: pythonExecution.hostStatus,
        leanHostStatus: leanExecution.hostStatus,
        observedPythonRuntime: pythonExecution.observedRuntime,
        observedLeanRuntime: leanExecution.observedRuntime,
        disconnectedDuringExecution:
          pythonExecution.disconnectedDuringRun || leanExecution.disconnectedDuringRun,
      }),
    [
      agentState,
      pythonExecution.hostStatus,
      pythonExecution.observedRuntime,
      pythonExecution.disconnectedDuringRun,
      leanExecution.hostStatus,
      leanExecution.observedRuntime,
      leanExecution.disconnectedDuringRun,
    ],
  );

  const handleRefreshRuntimeCapabilities = useCallback(() => {
    void pythonExecution.refreshCapabilities();
    void leanExecution.refreshCapabilities();
  }, [pythonExecution, leanExecution]);

  const [agentOpenRequest, setAgentOpenRequest] = useState<AgentOpenRequest | null>(null);
  const [backupOpenRequest, setBackupOpenRequest] = useState<BackupOpenRequest | null>(null);
  const [cloudOpenRequest, setCloudOpenRequest] = useState<CloudOpenRequest | null>(null);
  const [cloudSignOutRequest, setCloudSignOutRequest] = useState<CloudSignOutRequest | null>(null);
  const [helpOpenRequest, setHelpOpenRequest] = useState<HelpOpenRequest | null>(null);

  // Keep latest controller methods accessible inside popstate without stale closures.
  const controllerRef = useRef(controller);
  controllerRef.current = controller;

  const commitRoute = useCallback((next: AppRoute, historyMode: 'push' | 'replace' | 'none') => {
    const prev = routeRef.current;
    routeRef.current = next;
    setRoute(next);
    if (next.kind !== 'notebook' && next.kind !== 'notebook-settings') {
      setInspectorOpen(false);
    }
    if (historyMode === 'push' && !areAppRoutesEqual(prev, next)) {
      window.history.pushState(null, '', formatAppRoute(next));
    } else if (historyMode === 'replace') {
      window.history.replaceState(null, '', formatAppRoute(next));
    }
  }, []);

  const navigateTo = useCallback(
    (next: AppRoute): boolean => {
      const targetNotebookId = getRouteNotebookId(next);
      if (targetNotebookId) {
        const res = controllerRef.current.selectNotebook(targetNotebookId);
        if (!res.ok && res.reason === 'cancelled') {
          return false;
        }
      }
      commitRoute(next, 'push');
      return true;
    },
    [commitRoute],
  );

  // Hydrate direct deep link (/notebooks/:id or /notebooks/:id/settings) once IndexedDB finishes loading.
  useEffect(() => {
    if (controller.loading) return;
    const targetId = getRouteNotebookId(route);
    if (!targetId) return;
    if (controller.activeNotebook?.id === targetId) return;
    const exists = controller.rawNotebooks.some((item) => item.id === targetId);
    if (exists) {
      controller.selectNotebook(targetId);
    }
  }, [controller, route]);

  // Browser Back/Forward handling with unsaved-work rollback so URL and active notebook never diverge.
  useEffect(() => {
    function handlePopState() {
      const { route: nextRoute } = parseAppRoute(window.location.pathname);
      const targetId = getRouteNotebookId(nextRoute);
      if (targetId && !controllerRef.current.loading) {
        const res = controllerRef.current.selectNotebook(targetId);
        if (!res.ok && res.reason === 'cancelled') {
          // User declined discarding unsaved work: restore previous route URL deterministically.
          window.history.pushState(null, '', formatAppRoute(routeRef.current));
          return;
        }
      }
      commitRoute(nextRoute, 'none');
    }
    window.addEventListener('popstate', handlePopState);
    return () => window.removeEventListener('popstate', handlePopState);
  }, [commitRoute]);

  const handleOpenAgent = useCallback(() => {
    setAgentOpenRequest((prev) => ({ id: (prev?.id ?? 0) + 1 }));
  }, []);

  const handleOpenBackup = useCallback(() => {
    setBackupOpenRequest((prev) => ({ id: (prev?.id ?? 0) + 1 }));
  }, []);

  const handleOpenCloud = useCallback((tab: CloudDialogTab) => {
    setCloudOpenRequest((prev) => ({ id: (prev?.id ?? 0) + 1, tab }));
  }, []);

  const handleSignOutCloud = useCallback(() => {
    setCloudSignOutRequest((prev) => ({ id: (prev?.id ?? 0) + 1 }));
  }, []);

  const handleOpenHelp = useCallback(() => {
    setHelpOpenRequest((prev) => ({ id: (prev?.id ?? 0) + 1 }));
  }, []);

  const handleCreateNotebook = useCallback(async () => {
    await controllerRef.current.createNewNotebook((draftId) => {
      commitRoute({ kind: 'notebook', notebookId: draftId }, 'push');
    });
  }, [commitRoute]);

  const handleCreateDemoNotebook = useCallback(async () => {
    await controllerRef.current.createDemoNotebook((demoId) => {
      commitRoute({ kind: 'notebook', notebookId: demoId }, 'push');
    });
  }, [commitRoute]);

  const handleSelectNotebookFromPicker = useCallback(
    (id: string): boolean => {
      const next: AppRoute =
        routeRef.current.kind === 'notebook-settings'
          ? { kind: 'notebook-settings', notebookId: id }
          : { kind: 'notebook', notebookId: id };
      return navigateTo(next);
    },
    [navigateTo],
  );

  const handleResumeActiveNotebook = useCallback(() => {
    const active = controllerRef.current.activeNotebook;
    if (!active) return;
    commitRoute({ kind: 'notebook', notebookId: active.id }, 'push');
  }, [commitRoute]);

  const routeNotebookId = getRouteNotebookId(route);
  const activeMatchesRoute =
    routeNotebookId !== null &&
    controller.activeNotebook !== null &&
    controller.activeNotebook.id === routeNotebookId;

  const missingParentCount = controller.inspector.snapshot.readModel.diagnostics.missingParents.length;

  function renderMainContent() {
    if (route.kind === 'home' || route.kind === 'library') {
      return (
        <ResearchHomeView
          mode={route.kind}
          notebooks={controller.rawNotebooks}
          activeNotebook={controller.activeNotebook}
          hasUnsavedWork={controller.hasUnsavedWork}
          loading={controller.loading}
          busy={controller.busy}
          error={controller.error}
          invalidCount={controller.invalid}
          cloudState={cloudState}
          onCreateNotebook={handleCreateNotebook}
          onCreateDemoNotebook={handleCreateDemoNotebook}
          onOpenNotebook={(id) => {
            navigateTo({ kind: 'notebook', notebookId: id });
          }}
          onResumeActiveNotebook={handleResumeActiveNotebook}
          onOpenLibrary={() => navigateTo({ kind: 'library' })}
          onOpenAgent={handleOpenAgent}
          onOpenBackup={handleOpenBackup}
          onOpenCloud={handleOpenCloud}
          onOpenHelp={handleOpenHelp}
          onRefresh={controller.refresh}
        />
      );
    }

    if (route.kind === 'global-settings') {
      return (
        <GlobalSettingsView
          theme={controller.theme}
          themeNotice={controller.themeNotice}
          localNotebookCount={controller.rawNotebooks.length}
          activeNotebook={controller.activeNotebook}
          hasUnsavedWork={controller.hasUnsavedWork}
          agentState={agentState}
          runtimeOnboarding={runtimeOnboarding}
          cloudState={cloudState}
          onSetTheme={controller.setTheme}
          onOpenAgent={handleOpenAgent}
          onOpenBackup={handleOpenBackup}
          onOpenCloud={handleOpenCloud}
          onOpenHelp={handleOpenHelp}
          onSignOutCloud={handleSignOutCloud}
          onResumeActiveNotebook={handleResumeActiveNotebook}
        />
      );
    }

    // Notebook or Notebook Settings route
    if (controller.loading) {
      return (
        <div className="sig-page">
          <div className="sig-state-card" role="status">
            Opening notebook from local browser storage…
          </div>
        </div>
      );
    }

    if (!activeMatchesRoute || !controller.activeNotebook) {
      return (
        <div className="sig-page">
          <section className="sig-not-found" aria-labelledby="sig-not-found-heading">
            <h1 id="sig-not-found-heading">Notebook not found on this device</h1>
            <p>
              No local notebook matching <code>{route.notebookId}</code> exists in this
              browser&apos;s storage. Your other saved local notebooks are untouched.
            </p>
            <div className="sig-settings-actions">
              <Button variant="primary" onClick={() => navigateTo({ kind: 'home' })}>
                <ArrowLeft size={14} aria-hidden="true" />
                <span>Return to Research Home</span>
              </Button>
              <Button variant="secondary" onClick={() => navigateTo({ kind: 'library' })}>
                <FolderOpen size={14} aria-hidden="true" />
                <span>Browse Library</span>
              </Button>
              <Button variant="ghost" onClick={controller.refresh}>
                <RefreshCw size={14} aria-hidden="true" />
                <span>Refresh storage</span>
              </Button>
            </div>
          </section>
        </div>
      );
    }

    if (route.kind === 'notebook-settings') {
      return (
        <NotebookSettingsView
          notebook={controller.activeNotebook}
          dirty={controller.dirty}
          hasUnsavedWork={controller.hasUnsavedWork}
          busy={controller.busy}
          saveError={controller.error}
          missingParentCount={missingParentCount}
          cloudState={cloudState}
          cloudSync={cloudSync}
          onRenameNotebook={controller.renameAndPersist}
          onBackToEditor={() =>
            navigateTo({ kind: 'notebook', notebookId: controller.activeNotebook!.id })
          }
          onOpenInspector={() => {
            navigateTo({ kind: 'notebook', notebookId: controller.activeNotebook!.id });
            setInspectorOpen(true);
          }}
          onOpenCloud={handleOpenCloud}
        />
      );
    }

    return (
      <NotebookWorkspace
        embedded
        theme={controller.theme}
        themeNotice={controller.themeNotice}
        items={controller.items}
        note={controller.note}
        dirty={controller.dirty}
        busy={controller.busy}
        loading={controller.loading}
        error={controller.error}
        invalid={controller.invalid}
        previews={controller.previews}
        active={controller.active}
        sidebar={controller.sidebar}
        state={controller.state}
        toggleTheme={controller.toggleTheme}
        toggleSidebar={controller.toggleSidebar}
        newNote={() => {
          void handleCreateNotebook();
        }}
        select={(id) => {
          navigateTo({ kind: 'notebook', notebookId: id });
        }}
        persist={controller.persist}
        refresh={controller.refresh}
        rename={controller.rename}
        updateSource={controller.updateSource}
        insert={controller.insert}
        reorder={controller.reorder}
        updatePlotConfig={controller.updatePlotConfig}
        remove={controller.remove}
        mode={controller.mode}
        previewAll={controller.previewAll}
        activate={controller.activate}
        renderMarkdown={controller.renderMarkdown}
        renderPlot={controller.renderPlot}
        renderPythonToolbar={(ctx) => (
          <PythonCellToolbar
            index={ctx.index}
            view={pythonExecution.getCellView(ctx.cellId)}
            busy={ctx.busy}
            onRun={() => void pythonExecution.runCell(ctx.cellId)}
            onCancel={() => void pythonExecution.cancelCell(ctx.cellId)}
          />
        )}
        renderPythonOutput={(ctx) => (
          <PythonCellOutput
            index={ctx.index}
            view={pythonExecution.getCellView(ctx.cellId)}
            onClearOutput={() => pythonExecution.clearOutput(ctx.cellId)}
          />
        )}
        renderLeanToolbar={(ctx) => (
          <LeanCellToolbar
            index={ctx.index}
            view={leanExecution.getCellView(ctx.cellId)}
            busy={ctx.busy}
            onCheck={() => void leanExecution.checkCell(ctx.cellId)}
            onCancel={() => void leanExecution.cancelCell(ctx.cellId)}
          />
        )}
        renderLeanOutput={(ctx) => (
          <LeanCellOutput
            index={ctx.index}
            view={leanExecution.getCellView(ctx.cellId)}
            onClearOutput={() => leanExecution.clearOutput(ctx.cellId)}
          />
        )}
        renderCodeEditor={(ctx) => (
          <CodeCellEditor
            id={`source-${ctx.cellId}`}
            language={ctx.language}
            ariaLabel={ctx.ariaLabel}
            value={ctx.source}
            placeholder={ctx.placeholder}
            disabled={ctx.disabled}
            onChange={ctx.onChange}
          />
        )}
      />
    );
  }

  return (
    <TooltipProvider>
      <div className="app-shell">
        <SigmathShell
          route={route}
          theme={controller.theme}
          themeNotice={controller.themeNotice}
          activeNotebook={controller.activeNotebook}
          notebooks={controller.rawNotebooks}
          dirty={controller.hasUnsavedWork}
          busy={controller.busy}
          inspectorOpen={inspectorOpen && activeMatchesRoute}
          inspectorPanelId={INSPECTOR_PANEL_ID}
          missingParentCount={missingParentCount}
          agentState={agentState}
          cloudState={cloudState}
          onNavigate={navigateTo}
          onSelectNotebook={handleSelectNotebookFromPicker}
          onCreateNotebook={handleCreateNotebook}
          onRenameNotebook={controller.renameAndPersist}
          onToggleTheme={controller.toggleTheme}
          onToggleInspector={() => {
            if (!activeMatchesRoute) return;
            setInspectorOpen((open) => !open);
          }}
          onOpenAgent={handleOpenAgent}
          onOpenBackup={handleOpenBackup}
          onOpenCloud={handleOpenCloud}
          onOpenHelp={handleOpenHelp}
          onSignOutCloud={handleSignOutCloud}
        >
          {renderMainContent()}
        </SigmathShell>

        {/* Single authoritative dialog instances (no duplicated state machines) */}
        <AgentConnectionControls
          renderTrigger={false}
          openRequest={agentOpenRequest}
          onStateChange={setAgentState}
          onExecutionTransportChange={setExecutionTransport}
          runtimeOnboarding={runtimeOnboarding}
          onRefreshCapabilities={handleRefreshRuntimeCapabilities}
        />
        <BackupControls
          renderTrigger={false}
          refresh={controller.refreshLibrary}
          openRequest={backupOpenRequest}
        />
        <CloudAccountControls
          renderTrigger={false}
          openRequest={cloudOpenRequest}
          signOutRequest={cloudSignOutRequest}
          onStateChange={setCloudState}
          onRefreshLibrary={controller.refreshLibrary}
          onOpenLocalNotebook={(localNotebookId) =>
            navigateTo({ kind: 'notebook', notebookId: localNotebookId })
          }
        />
        <HelpAboutDialog
          openRequest={helpOpenRequest}
          onOpenAgent={handleOpenAgent}
          onOpenBackup={handleOpenBackup}
        />
        <DependencyInspector
          id={INSPECTOR_PANEL_ID}
          open={inspectorOpen && activeMatchesRoute}
          controller={controller.inspector}
          onClose={() => setInspectorOpen(false)}
        />
      </div>
    </TooltipProvider>
  );
}

createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
