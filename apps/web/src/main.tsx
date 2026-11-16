import React from 'react';
import {createRoot} from 'react-dom/client';
import {useNotebookController} from './application/useNotebookController';
import {NotebookWorkspace} from './ui/NotebookWorkspace';
import {BackupControls} from './application/BackupControls';
import {AgentConnectionControls} from './application/AgentConnectionControls';
import './ui/styles/fonts.css';
import './ui/styles/notebook.css';

function App() {
  const {refreshLibrary, ...workspace} = useNotebookController();
  return <NotebookWorkspace {...workspace} applicationActions={<><AgentConnectionControls/><BackupControls refresh={refreshLibrary}/></>}/>;
}
createRoot(document.getElementById('root')!).render(<React.StrictMode><App/></React.StrictMode>);
