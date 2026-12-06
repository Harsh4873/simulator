import type {RateCard,RateGame,Slate} from './types.ts';
import {validateGame,validateGeneration} from './validate-card.ts';
import {InsufficientRosterError} from './roster-capacity.ts';
export interface ForecastArchive {slate:Slate;card:RateCard;source_lineage?:{input_hash:string;model_hash:string;maximum_event_start:string|null;training_event_ids:string[];roster?:import("./fit.ts").RosterPlayer[];injuries?:import("./fit.ts").InjuryInput[]}}
/** ESPN boxes and scoreboards format the same tip as 2026-11-07T00:00Z and 2026-11-07T00:00:00Z. */
export function sameInstant(a:string,b:string):boolean{const x=Date.parse(a),y=Date.parse(b);return Number.isFinite(x)&&x===y;}
export function archivedForecast(archives:ForecastArchive[],eventId:string,tip:string,version:string):ForecastArchive|null{
 const valid=archives.filter(a=>{
  try{validateGeneration(a.slate,a.card);}catch{return false;}
  const cutoff=a.card.generated_at;
  const game=a.slate.games.find(g=>g.event_id===eventId);
  if(!cutoff||!game||!sameInstant(game.start_time,tip)||Date.parse(cutoff)>=Date.parse(tip)||a.card.model_version!==version)return false;
  const lineage=a.source_lineage;
  return !!lineage&&a.card.input_hash===lineage.input_hash&&a.card.model_hash===lineage.model_hash&&!lineage.training_event_ids.includes(eventId)&&(!lineage.maximum_event_start||Date.parse(lineage.maximum_event_start)<Date.parse(cutoff));
 });
 return valid.sort((a,b)=>Date.parse(b.card.generated_at!)-Date.parse(a.card.generated_at!))[0]??null;
}

/**
 * The card a viewer could have seen before tip: the newest archive generated before the tip that holds the game and
 * did not train on it. Unlike archivedForecast this ignores the model version, because it is what was shown, not a
 * like-for-like evaluation sample.
 */
export function preTipGame(archives:readonly ForecastArchive[],eventId:string,tip:string):{game:RateGame;frozen_at:string}|null{
 const tipMs=Date.parse(tip);
 if(!Number.isFinite(tipMs))return null;
 let best:{game:RateGame;frozen_at:string}|null=null;
 for(const a of archives){
  const at=a.card?.generated_at;
  if(!at||!(Date.parse(at)<tipMs)||(best&&Date.parse(best.frozen_at)>=Date.parse(at)))continue;
  const slateGame=a.slate?.games?.find(g=>g.event_id===eventId);
  if(!slateGame||!sameInstant(slateGame.start_time,tip)||a.source_lineage?.training_event_ids.includes(eventId))continue;
  const game=a.card.games?.find(g=>g.event_id===eventId);
  if(!game)continue;
  try{validateGame(game);}catch(error){if(!(error instanceof InsufficientRosterError)||game.simulation_error!==error.message)continue;}
  const {frozen_at:_f,rebuilt:_r,...rest}=game;void _f;void _r;
  best={game:{...rest,frozen_at:at},frozen_at:at};
 }
 return best;
}
