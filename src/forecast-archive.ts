import type {RateCard,RateGame,Slate,SlateGame} from './types.ts';
import { chicagoDate } from './date.ts';
import type { CompletedEvent } from './parse-summary.ts';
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

/** Choose one archived input set per settled game for a refit with the current model family. */
export function replayArchiveGroups(
  archives: readonly {file: string; data: ForecastArchive}[],
  events: ReadonlyMap<string, CompletedEvent>,
  before?: string,
): Map<string, {archive: ForecastArchive; games: SlateGame[]}> {
  const latest = new Map<string, {file: string; archive: ForecastArchive; game: SlateGame; at: number}>();
  for (const {file, data} of archives) {
    const {card, slate, source_lineage: lineage} = data;
    if (!card?.generated_at || !slate?.generated_at || !sameInstant(card.generated_at, slate.generated_at)) continue;
    if (!lineage || !Array.isArray(lineage.roster) || !Array.isArray(lineage.injuries) || !Array.isArray(lineage.training_event_ids)) continue;
    if (!card.input_hash || !card.model_hash || card.input_hash !== lineage.input_hash || card.model_hash !== lineage.model_hash) continue;
    const at = Date.parse(card.generated_at);
    const cutoff = Date.parse(card.source_cutoff ?? card.generated_at);
    if (!(cutoff <= at)) continue;
    const ids = new Set(lineage.training_event_ids);
    if (lineage.maximum_event_start && !(Date.parse(lineage.maximum_event_start) < cutoff)) continue;
    if (lineage.injuries.some(injury => injury.reported_at && !(Date.parse(injury.reported_at) <= cutoff))) continue;
    // A missing training box would silently refit on another sample. Validate the declared IDs independently of its summary.
    if ([...ids].some(id => {
      const box = events.get(id);
      const final = box?.play_history?.final_observed_at;
      return !box || !(Date.parse(box.start_time) < cutoff) || !!final && !(Date.parse(final) < cutoff);
    })) continue;
    for (const game of slate.games) {
      if ((before && game.date >= before) || game.status_state !== 'pre' || game.completed || ids.has(game.event_id)) continue;
      const target = events.get(game.event_id);
      if (!target || target.event_id !== game.event_id || !sameInstant(game.start_time, target.start_time) || !(at < Date.parse(target.start_time))) continue;
      if (game.date !== chicagoDate(new Date(target.start_time))) continue;
      if (game.away.team_id !== target.away_team_id || game.home.team_id !== target.home_team_id || game.season !== target.season) continue;
      const rate = card.games.find(row => row.event_id === game.event_id);
      if (!rate || rate.rebuilt || rate.frozen_at || rate.away_team_id !== target.away_team_id || rate.home_team_id !== target.home_team_id) continue;
      if ((latest.get(game.event_id)?.at ?? -Infinity) < at) latest.set(game.event_id, {file, archive: data, game, at});
    }
  }
  const groups = new Map<string, {archive: ForecastArchive; games: SlateGame[]}>();
  for (const {file, archive, game} of latest.values()) {
    const group = groups.get(file) ?? {archive, games: []};
    group.games.push(game);
    groups.set(file, group);
  }
  return groups;
}

/** A box with unknown minutes or a roster omission has no individual outcome. */
export function replayPlayerOutcome(event: CompletedEvent, athleteId: string, teamId: string): {minutes: number; pts: number} | null {
  if (event.unknown_minutes?.includes(athleteId)) return null;
  const box = event.players.find(row => row.athlete_id === athleteId && row.team_id === teamId);
  if (box) return {minutes: box.minutes, pts: box.pts};
  const dnp = event.participation?.some(row => row.athlete_id === athleteId && row.team_id === teamId && !row.played);
  return dnp ? {minutes: 0, pts: 0} : null;
}
