import {existsSync,readFileSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
export function validatePublicText(text,path='input'){
  // Public contact data is unnecessary here; only the approved commit identity is permitted.
  const allowed=new Set(['43502626+Harsh4873@users.noreply.github.com']);
  for(const match of text.matchAll(/[A-Za-z0-9_.+\[\]-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g))if(!allowed.has(match[0]))throw new Error(`Unapproved email in ${path}`);
  if(/(?:owner[_ -]?(?:real[_ -]?name|home[_ -]?(?:address|location)|personal[_ -]?email))\s*[:=]\s*["']?[^\s"'}]+/i.test(text))throw new Error(`Personal owner metadata in ${path}`);
}
// Scans every tracked or new file in the working tree. A tracked file that a refresh just deleted (a withdrawn
// artifact such as public/data/prop-calibration.json) has nothing left to publish, so it is skipped rather than
// failing verification before the commit step can record the deletion.
export function validateRepository(cwd='.'){
  const files=execFileSync('git',['ls-files','-z','--cached','--others','--exclude-standard'],{cwd,encoding:'utf8'}).split('\0').filter(Boolean);
  let scanned=0;
  for(const path of new Set(files)){
    if(/\.(?:png|jpg|gz|ico|woff2?)$/.test(path))continue;
    const full=join(cwd,path);
    if(!existsSync(full))continue;
    validatePublicText(readFileSync(full,'utf8'),path);
    scanned++;
  }
  return scanned;
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)validateRepository();
