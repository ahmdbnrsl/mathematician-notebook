import fs from 'node:fs';
import {ROOT,BASELINE,STATE,args,bootstrap,makeBaseline,json,fileAt} from './lib.mjs';
try {
  const options=args(process.argv.slice(2),{'--output':true,'--dry-run':false,'--refresh-baseline':false});
  if(options['--refresh-baseline']) {
    if(options['--output']||options['--dry-run'])throw Error('Baseline refresh is a separate review operation');
    if(fs.existsSync(fileAt(ROOT,STATE)))throw Error('Archive the reviewed sync provenance in Git before resetting the baseline; automatic state reset is forbidden');
    fs.writeFileSync(fileAt(ROOT,BASELINE),json(makeBaseline()));
    console.log('Updated trusted baseline. Review/commit it with contract changes before exporting. No UI Lab was overwritten.');
  } else console.log(JSON.stringify(bootstrap(options['--output'],{dryRun:!!options['--dry-run']}),null,2));
} catch(e) {console.error(e.message);process.exitCode=1;}
