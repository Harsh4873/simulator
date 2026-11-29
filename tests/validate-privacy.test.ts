import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,writeFileSync,unlinkSync,rmSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {validateRepository} from '../scripts/validate-privacy.mjs';

function fixtureRepo(){
  const dir=mkdtempSync(join(tmpdir(),'privacy-'));
  const git=(...args:string[])=>execFileSync('git',args,{cwd:dir,stdio:'ignore'});
  git('init','-q');
  mkdirSync(join(dir,'public/data'),{recursive:true});
  writeFileSync(join(dir,'public/data/prop-calibration.json'),'{"groups":{}}\n');
  writeFileSync(join(dir,'public/data/manifest.json'),'{"generated_at":"2026-11-29T00:00:00Z"}\n');
  git('add','-A');
  return dir;
}

test('a tracked artifact deleted by a refresh does not fail the privacy check',()=>{
  const dir=fixtureRepo();
  try{
    unlinkSync(join(dir,'public/data/prop-calibration.json'));
    assert.equal(validateRepository(dir),1);
    const script=resolve('scripts/validate-privacy.mjs');
    execFileSync(process.execPath,[script],{cwd:dir,stdio:'pipe'});
  }finally{rmSync(dir,{recursive:true,force:true});}
});

test('files still on disk are scanned when another tracked file is gone',()=>{
  const dir=fixtureRepo();
  try{
    unlinkSync(join(dir,'public/data/prop-calibration.json'));
    writeFileSync(join(dir,'public/data/manifest.json'),'{"contact":"'+'someone'+'@'+'example.net"}\n');
    assert.throws(()=>validateRepository(dir),/Unapproved email in public\/data\/manifest\.json/);
  }finally{rmSync(dir,{recursive:true,force:true});}
});
