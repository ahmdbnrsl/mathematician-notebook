import {ROOT,args,snapshot,plan,report,apply} from './lib.mjs';
try {
  const options=args(process.argv.slice(2),{'--source':true,'--dry-run':false,'--apply':false});
  if(!options['--source']||options['--apply']&&options['--dry-run'])throw Error('Use --source <committed UI Lab> [--dry-run | --apply]');
  const p=plan(snapshot(options['--source']),ROOT);
  console.log(JSON.stringify(report(p),null,2));
  if(options['--apply'])apply(p);
} catch(e) {console.error(e.message);process.exitCode=1;}
