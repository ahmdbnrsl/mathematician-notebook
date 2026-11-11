import React from 'react';
import {createRoot} from 'react-dom/client';
import {useNotebookController} from './application/useNotebookController';
import {NotebookWorkspace} from './ui/NotebookWorkspace';
import './ui/styles/fonts.css';
import './ui/styles/notebook.css';

function App() { return <NotebookWorkspace {...useNotebookController()}/>; }
createRoot(document.getElementById('root')!).render(<React.StrictMode><App/></React.StrictMode>);
