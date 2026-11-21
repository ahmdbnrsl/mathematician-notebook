import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { TooltipProvider } from './components/ui';
import { useNotebookController } from './application/useNotebookController';
import { NotebookWorkspace } from './ui/NotebookWorkspace';
import { BackupControls } from './application/BackupControls';
import { AgentConnectionControls } from './application/AgentConnectionControls';
import {
  CloudAccountControls,
  type CloudDialogTab,
  type CloudOpenRequest,
} from './application/CloudAccountControls';
import { EmptyWorkspaceGuide } from './application/EmptyWorkspaceGuide';
import { DependencyInspector, DependencyInspectorToggle } from './application/DependencyInspector';
import './ui/styles/fonts.css';
import './ui/styles/notebook.css';
import './application/mathTypography.css';

const INSPECTOR_PANEL_ID = 'dependency-inspector-panel';

function App() {
  const { refreshLibrary, inspector, ...workspace } = useNotebookController();
  const [inspectorOpen, setInspectorOpen] = useState(false);
  const [cloudOpenRequest, setCloudOpenRequest] = useState<CloudOpenRequest | null>(null);

  function openCloudDialog(tab: CloudDialogTab) {
    setCloudOpenRequest((prev) => ({ id: (prev?.id ?? 0) + 1, tab }));
  }

  return (
    <TooltipProvider>
      <div className="app-shell">
        <NotebookWorkspace
          {...workspace}
          applicationActions={
            <>
              <AgentConnectionControls />
              <BackupControls refresh={refreshLibrary} />
              <DependencyInspectorToggle
                open={inspectorOpen}
                controlsId={INSPECTOR_PANEL_ID}
                missingParentCount={inspector.snapshot.readModel.diagnostics.missingParents.length}
                onToggle={() => setInspectorOpen((open) => !open)}
              />
              <CloudAccountControls openRequest={cloudOpenRequest} />
            </>
          }
        />
        <EmptyWorkspaceGuide
          visible={!workspace.note && !workspace.loading}
          savedCount={workspace.items.length}
          onOpenCloud={openCloudDialog}
        />
        <DependencyInspector
          id={INSPECTOR_PANEL_ID}
          open={inspectorOpen}
          controller={inspector}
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
