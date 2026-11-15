import {expect,it} from 'vitest';
import {nextUntitledTitle} from './notebookTitles';

it('starts at one and chooses the lowest free positive number',()=>{
  expect(nextUntitledTitle([])).toBe('Untitled notebook 1');
  expect(nextUntitledTitle(['Untitled notebook 1','Untitled notebook 2'])).toBe('Untitled notebook 3');
  expect(nextUntitledTitle(['Untitled notebook 3','Untitled notebook 1'])).toBe('Untitled notebook 2');
});
it('uses exact titles without normalizing or mutating old/custom names',()=>{
  const titles=['Untitled notebook','Custom research','Untitled notebook 01','Untitled notebook 0','untitled notebook 1','Untitled notebook 1 ','Untitled notebook 999999999999999999999999'];
  const before=[...titles];expect(nextUntitledTitle(titles)).toBe('Untitled notebook 1');expect(titles).toEqual(before);
});
it('duplicates and ordering do not change numbering, and deletions free a number',()=>{
  const titles=['Untitled notebook 2','Untitled notebook 1','Untitled notebook 2'];
  expect(nextUntitledTitle(titles)).toBe('Untitled notebook 3');
  expect(nextUntitledTitle([...titles].reverse())).toBe('Untitled notebook 3');
  expect(nextUntitledTitle(titles.filter(t=>t!=='Untitled notebook 1'))).toBe('Untitled notebook 1');
});
