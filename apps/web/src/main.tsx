import React, {useState} from 'react';
import {createRoot} from 'react-dom/client';
import {useNotebookController} from './application/useNotebookController';
import {NotebookWorkspace} from './ui/NotebookWorkspace';
import {BackupControls} from './application/BackupControls';
import {AgentConnectionControls} from './application/AgentConnectionControls';
import {CloudAccountControls} from './application/CloudAccountControls';
import {DependencyInspector, DependencyInspectorToggle} from './application/DependencyInspector';
import './ui/styles/fonts.css';
import './ui/styles/notebook.css';
import './application/mathTypography.css';

const INSPECTOR_PANEL_ID = 'dependency-inspector-panel';

function App() {
  const {refreshLibrary, inspector, ...workspace} = useNotebookController();
  const [inspectorOpen, setInspectorOpen] = useState(false);
  return (
    <div className="app-shell">
      <NotebookWorkspace
        {...workspace}
        applicationActions={
          <>
            <AgentConnectionControls/>
            <BackupControls refresh={refreshLibrary}/>
            <DependencyInspectorToggle
              open={inspectorOpen}
              controlsId={INSPECTOR_PANEL_ID}
              missingParentCount={inspector.snapshot.readModel.diagnostics.missingParents.length}
              onToggle={() => setInspectorOpen(open => !open)}
            />
            <CloudAccountControls/>
          </>
        }
      />
      <DependencyInspector
        id={INSPECTOR_PANEL_ID}
        open={inspectorOpen}
        controller={inspector}
        onClose={() => setInspectorOpen(false)}
      />
    </div>
  );
}
createRoot(document.getElementById('root')!).render(<React.StrictMode><App/></React.StrictMode>);
