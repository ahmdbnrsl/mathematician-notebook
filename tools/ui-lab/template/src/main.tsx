import React, {useState} from 'react';
import {createRoot} from 'react-dom/client';
import Markdown from 'react-markdown';
import {NotebookWorkspace} from './ui/NotebookWorkspace';
import type {NotebookWorkspaceProps, NotebookView} from './contracts/notebook-view';
import './ui/styles/fonts.css';
import './ui/styles/notebook.css';

const scenarios = ['mixed', 'empty', 'long', 'saved', 'unsaved', 'error', 'loading'] as const;
type Scenario = typeof scenarios[number];
const initial: NotebookView = {id:'fixture-notebook', title:'Finite sums — UI fixture', cells:[
  {id:'fixture-1',source:'# A finite sum\n\nConsider **square numbers** and *boundary cases*.\n\n## Working hypothesis\n\nThis is a Markdown presentation fixture, not a verified proof.\n\n```text\ns(n) = sum(k * k for k in range(1, n + 1))\n```'},
  {id:'fixture-2',source:'## Next observation\n\n- Check the boundary.\n- Record the question.'},
]};
function Preview() {
  const developer = new URLSearchParams(location.search).get('dev') === '1';
  const [scenario,setScenario]=useState<Scenario>('mixed');
  const [note,setNote]=useState(initial);
  const [previews,setPreviews]=useState<ReadonlySet<string>>(new Set(['fixture-1']));
  const [sidebar,setSidebar]=useState(true);
  const [active,setActive]=useState<string|null>(null);
  const [theme,setTheme]=useState<'light'|'dark'>('light');
  function choose(value: Scenario) {
    setScenario(value);
    setNote({...initial,cells:value==='empty'?[]:initial.cells.map(c=>({...c,source:value==='long'?c.source+'\n\n'+('A longer explanation with inline `notation` and careful boundary observations. '.repeat(40)):c.source}))});
    setPreviews(new Set(['fixture-1']));
  }
  const busy=scenario==='loading';
  const props: NotebookWorkspaceProps = {
    theme,themeNotice:'',
    note,items:[{id:note.id,title:note.title,cellCount:note.cells.length,updatedLabel:'Fixture'}],
    busy,loading:busy,dirty:scenario==='unsaved',error:scenario==='error'?'Simulated save conflict. No storage request was made.':'',invalid:0,
    previews,active,sidebar,state:busy?'Saving… (simulated)':scenario==='error'?'Save needs attention (simulated)':scenario==='unsaved'?'Unsaved changes (simulated)':'Saved locally (simulated)',
    toggleTheme:()=>{const next=theme==='light'?'dark':'light';setTheme(next);document.documentElement.dataset.theme=next;},
    toggleSidebar:()=>setSidebar(!sidebar),newNote:()=>choose('empty'),select:()=>{},persist:()=>setScenario('saved'),refresh:()=>setScenario('saved'),
    rename:title=>setNote({...note,title}),updateSource:(id,source)=>setNote({...note,cells:note.cells.map(c=>c.id===id?{...c,source}:c)}),
    insert:at=>{const cells=[...note.cells];cells.splice(at,0,{id:crypto.randomUUID(),source:''});setNote({...note,cells});},
    remove:id=>setNote({...note,cells:note.cells.filter(c=>c.id!==id)}),activate:setActive,
    mode:(id,preview)=>setPreviews(old=>{const next=new Set(old);if(preview)next.add(id);else next.delete(id);return next;}),
    previewAll:()=>setPreviews(previews.size===note.cells.length?new Set():new Set(note.cells.map(c=>c.id))),
    renderMarkdown:source=><Markdown skipHtml>{source||'*Empty fixture cell*'}</Markdown>,
  };
  return <>{developer && <div style={{padding:12,fontFamily:'Inter, sans-serif',background:'var(--surface)',color:'var(--text)'}}>
    <strong>UI Lab — in-memory visual simulation only</strong>{' '}
    <label>Scenario <select value={scenario} onChange={e=>choose(e.target.value as Scenario)}>{scenarios.map(s=><option key={s}>{s}</option>)}</select></label>
    <button onClick={()=>{choose(scenario);setActive(null);setSidebar(true);}}>Reset fixture</button><span> · Resize browser for narrow/wide layouts. Reload resets fixtures.</span>
  </div>}<NotebookWorkspace {...props}/><small>Preview only — edits and saves are temporary.</small></>;
}
createRoot(document.getElementById('root')!).render(<React.StrictMode><Preview/></React.StrictMode>);
