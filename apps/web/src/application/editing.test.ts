import {it,expect} from 'vitest';
import {reading,editing} from './editing';
it('reading and single editing preserve source and ordering',()=>{const cells=[{id:'a',source:'draft $x$'},{id:'b',source:'second'}];const before=JSON.stringify(cells);expect([...reading(cells)]).toEqual(['a','b']);expect([...editing(cells,'a')]).toEqual(['b']);expect([...editing(cells,'b')]).toEqual(['a']);expect(JSON.stringify(cells)).toBe(before);expect([...reading([])]).toEqual([]);});
