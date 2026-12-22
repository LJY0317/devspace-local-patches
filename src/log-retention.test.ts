import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,writeFileSync,utimesSync,readdirSync,rmSync,readFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {appendLogFile,LOG_RETENTION,logEvent} from './logger.js';
test('file log retention uses age and aggregate bytes, preserving small segments and unrelated files',()=>{
 const root=mkdtempSync(join(tmpdir(),'devspace-log-retention-'));
 try{
  const file=join(root,'events.jsonl'),now=Date.now();
  for(let i=0;i<20;i++)writeFileSync(`${file}.${now}-${i.toString(16)}`,'small');
  const old=`${file}.1-abc`;writeFileSync(old,'expired');utimesSync(old,new Date(now-31*86400000),new Date(now-31*86400000));
  writeFileSync(join(root,'personal.txt'),'preserve');appendLogFile(file,'first\n',now);
  assert.equal(readdirSync(root).filter(n=>n.startsWith('events.jsonl.')).length,20);
  const large=`${file}.2-abc`;writeFileSync(large,Buffer.alloc(LOG_RETENTION.totalBytes));
  appendLogFile(file,'second\n',now+3600001);
  assert.ok(!readdirSync(root).includes('events.jsonl.2-abc'));
  assert.equal(readFileSync(join(root,'personal.txt'),'utf8'),'preserve');
  writeFileSync(file,Buffer.alloc(LOG_RETENTION.fileBytes));appendLogFile(file,'third\n',now+3600002);
  assert.equal(readFileSync(file,'utf8'),'third\n');
 } finally{rmSync(root,{recursive:true,force:true});}
});
test('a configured log file receives events instead of the unbounded host stream',(t)=>{
 const root=mkdtempSync(join(tmpdir(),'devspace-log-file-'));
 t.after(()=>rmSync(root,{recursive:true,force:true}));
 const file=join(root,'events.jsonl'),stdout=t.mock.method(console,'log',()=>{});
 logEvent({level:'info',format:'json',requests:true,assets:false,toolCalls:true,shellCommands:false,trustProxy:false,file},'info','example');
 assert.match(readFileSync(file,'utf8'),/"event":"example"/);
 assert.equal(stdout.mock.callCount(),0);
});
