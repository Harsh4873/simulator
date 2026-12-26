import {readdirSync,readFileSync} from 'node:fs';
import {join,relative} from 'node:path';
export function validateArtifact(root){
  function visit(dir){for(const e of readdirSync(dir,{withFileTypes:true})){
    const path=join(dir,e.name),rel=relative(root,path);
    if(e.isDirectory())visit(path);
    else if(!/^(index\.html|documentation\/index\.html|(favicon|apple-touch-icon|icon-192|icon-512|icon-maskable-512|social-card)\.png|manifest\.webmanifest|\.nojekyll|assets\/[\w.-]+\.(js|css)|data\/(slate|rate-card|manifest|health|picks|prop-calibration|nfl|nhl|cbb|esports|matchups|daily)\.json|data\/sims\/(index|\d+)\.json)$/.test(rel))throw new Error(`Unexpected public artifact: ${rel}`);
  }}
  visit(root);
  for(const f of ['data/slate.json','data/rate-card.json']){const data=JSON.parse(readFileSync(join(root,f),'utf8'));if(data.generator_sha==='local-uncommitted')throw new Error('Uncommitted generator provenance is not publishable');}
}
if(process.argv[1]?.endsWith('/validate-artifact.mjs'))validateArtifact('dist');
