import {describe,it,expect} from 'vitest';
import {resolveTheme,readTheme,writeTheme,THEME_KEY} from './theme';
describe('theme preference',()=>{
 it('uses system only without a valid explicit preference',()=>{expect(resolveTheme(null,true)).toBe('dark');expect(resolveTheme(null,false)).toBe('light');expect(resolveTheme('invalid',true)).toBe('dark');expect(resolveTheme('light',true)).toBe('light');expect(resolveTheme('dark',false)).toBe('dark');});
 it('persists and restores either choice independent of system',()=>{const values=new Map<string,string>();const store={getItem:(k:string)=>values.get(k)??null,setItem:(k:string,v:string)=>{values.set(k,v);}};for(const t of ['dark','light'] as const){expect(writeTheme(store,t)).toBe(true);expect(values.get(THEME_KEY)).toBe(t);expect(readTheme(store,t==='light')).toBe(t);}});
 it('handles blocked local storage without throwing',()=>{const store={getItem:()=>{throw new Error('blocked');},setItem:()=>{throw new Error('blocked');}};expect(readTheme(store,true)).toBe('dark');expect(writeTheme(store,'light')).toBe(false);});
});
