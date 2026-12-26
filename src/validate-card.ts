import { availablePlayer, fillThinRoster, rosterIssue, InsufficientRosterError } from './roster-capacity.ts';
import {freshnessBudget} from './refresh-window.ts';
import { healthyCheck, type RefreshHealth } from './generation.ts';
import { chicagoDate, recentChicagoDates } from './date.ts';
import { MAX_LEAD_TILT } from './lead-effect.ts';
import { USAGE_EXPONENT_RANGE } from './usage-concentration.ts';
import { MIN_DEFENSIVE_CREDIT } from './rebound-credit.ts';
import { MINUTES_ALLOCATION_RANGE } from './role-model.ts';
import type { RateCard, RateGame, Slate } from './types.ts';

export function validateGame(game: RateGame): void {
  if (!game.event_id || !game.away_team_id || !game.home_team_id || game.away_team_id === game.home_team_id) throw new Error('Invalid matchup');
  if (!Array.isArray(game.players)) throw new Error('Missing roster');
  const ids = new Set<string>();
  for (const p of game.players) {
    if (!p.athlete_id || ids.has(p.athlete_id)) throw new Error('Duplicate athlete membership');
    ids.add(p.athlete_id);
    if (![game.away_team_id, game.home_team_id].includes(p.team_id)) throw new Error('Player team mismatch');
    for (const key of ['minutes_mean', 'fga_per_min', 'fta_per_min', 'reb_per_min', 'ast_per_min', 'games', 'shooting_games'] as const) {
      if (!Number.isFinite(p[key]) || p[key] < 0) throw new Error(`Invalid ${key}`);
    }
    for (const key of ['tpa_given_fga', 'fg2_pct', 'tp_pct', 'ft_pct'] as const) {
      if (!Number.isFinite(p[key]) || p[key] < 0 || p[key] > 1) throw new Error(`Invalid ${key}`);
    }
    for(const key of ['stl_per_min','blk_per_min','tov_per_min','points_scale'] as const)if(p[key]!==undefined&&(!Number.isFinite(p[key])||p[key]!<0))throw new Error(`Invalid ${key}`);
    if(p.orb_share!==undefined&&(!Number.isFinite(p.orb_share)||p.orb_share<0||p.orb_share>1))throw new Error('Invalid orb_share');
    if(p.minutes_restriction!=null&&(!Number.isFinite(p.minutes_restriction)||p.minutes_restriction<0||p.minutes_restriction>48))throw new Error('Invalid minutes restriction');
    if (p.manual_status === 'in' && (p.minutes_restriction ?? 48) < 1) throw new Error(`Cannot rule ${p.name} in with a cap below one minute`);
    if(p.injury_note!=null&&(typeof p.injury_note!=='string'||p.injury_note.length===0||p.injury_note.length>280))throw new Error('Invalid injury note');
    if(p.play_probability !== undefined && (!Number.isFinite(p.play_probability)||p.play_probability<0||p.play_probability>1))throw new Error('Invalid participation probability');
    if (p.minutes_weight !== 0 && p.minutes_weight !== 1) throw new Error('Unknown availability');
  }
  if(game.context){
    const c=game.context;
    if(!Number.isFinite(c.league_efficiency)||c.league_efficiency<=0||!Number.isFinite(c.pace_sd)||c.pace_sd<0||!Number.isFinite(c.home_log_advantage))throw new Error('Invalid matchup model');
    const distribution=(xs:number[])=>{if(!Array.isArray(xs)||!xs.length||xs.some(x=>!Number.isFinite(x)||x<0)||Math.abs(xs.reduce((a,b)=>a+b,0)-1)>1e-6)throw new Error('Invalid fitted probability distribution');};
    if(c.fouls?.status==='fitted'){distribution(c.fouls.probabilities);for(const xs of Object.values(c.fouls.by_count))distribution(xs);}
    if(c.usage_concentration?.status==='fitted'&&[c.usage_concentration.shots,c.usage_concentration.trips,c.usage_concentration.assists??1,c.usage_concentration.rebounds??1].some(x=>!Number.isFinite(x)||x<USAGE_EXPONENT_RANGE[0]||x>USAGE_EXPONENT_RANGE[1]))throw new Error('Invalid usage concentration');
    if(c.rebound_credit?.status==='fitted'&&(!Number.isFinite(c.rebound_credit.defensive)||c.rebound_credit.defensive<MIN_DEFENSIVE_CREDIT||c.rebound_credit.defensive>1))throw new Error('Invalid rebound credit');
    if(c.minutes_spread?.status==='fitted'){
      const m=c.minutes_spread;
      if(!Array.isArray(m.edges)||!Array.isArray(m.quantiles)||m.quantiles.length!==m.edges.length+1||m.edges.some((x,i)=>!Number.isFinite(x)||x<=0||(i>0&&x<=m.edges[i-1])))throw new Error('Invalid minutes spread');
      for(const q of m.quantiles)if(!Array.isArray(q)||q.length<3||q.some((x,i)=>!Number.isFinite(x)||x<0||x>8||(i>0&&x<q[i-1])))throw new Error('Invalid minutes spread');
    }
    if(c.minutes_allocation?.status==='fitted'&&[c.minutes_allocation.add,c.minutes_allocation.cut].some(x=>!Number.isFinite(x)||x<MINUTES_ALLOCATION_RANGE[0]||x>MINUTES_ALLOCATION_RANGE[1]))throw new Error('Invalid minutes allocation');
    if(c.lead_effect?.status==='fitted'&&[c.lead_effect.early,c.lead_effect.late].some(x=>!Number.isFinite(x)||x<0||x>MAX_LEAD_TILT))throw new Error('Invalid lead effect');
    if(c.rotation_state?.status==='fitted'){for(const p of [...Object.values(c.rotation_state.shares),...Object.values(c.rotation_state.baseline)])if(!Number.isFinite(p)||p<=0||p>=1)throw new Error('Invalid fitted rotation probability');}
    if(c.free_throws?.status==='fitted'){
      const f=c.free_throws;distribution(f.trip_weights);if(f.trip_types?.length)distribution(f.trip_types.map(t=>t.weight));
      for(const p of [f.and_one_per_make,f.technical_per_possession,f.retained_per_possession??0])if(!Number.isFinite(p)||p<0||p>1)throw new Error('Invalid fitted foul probability');
      if(f.retained_per_possession&&f.retained_trip_weights)distribution(f.retained_trip_weights);
      if(f.late?.status==='fitted'&&[f.late.share,f.late.baseline_share].some(p=>!Number.isFinite(p)||p<=0||p>=1))throw new Error('Invalid late FT probability');
    }
    for(const p of [c.away,c.home]){
      for(const key of ['pace','offense','defense'] as const)if(!Number.isFinite(p[key])||p[key]<=0)throw new Error('Invalid team profile');
      for(const key of ['turnover_rate','offensive_rebound_rate','assist_rate'] as const)if(!Number.isFinite(p[key])||p[key]<0||p[key]>=1)throw new Error('Invalid team probability');
    }
  }
  for (const team of [game.away_team_id, game.home_team_id]) {
    const active = game.players.filter(p => p.team_id === team && availablePlayer(p));
    if (active.length >= 5 && !active.some(p => (p.replacement_level || p.shooting_games > 0) && p.fga_per_min > 0 && p.fta_per_min > 0)) throw new Error(`Missing shooting coverage: ${team}`);
  }
  const filled = fillThinRoster(game);
  const issue = rosterIssue(filled);
  if (issue) throw issue;
  if (game.simulation_error !== undefined && filled.players.length === game.players.length && !filled.thin_rotation) throw new Error('Unexpected simulation error on playable game');
}

export function validateGeneration(slate: Slate, card: RateCard): void {
  if (slate?.schema_version !== 1 || card?.schema_version !== 1 || !Array.isArray(slate.games) || !Array.isArray(card.games)) throw new Error('Invalid data schema');
  if (!slate.generated_at || !Number.isFinite(Date.parse(slate.generated_at)) || slate.generated_at !== card.generated_at || slate.date !== card.date) throw new Error('Mismatched data generations');
  if(card.generator_sha==='local-uncommitted')throw new Error('Uncommitted generator provenance is not publishable');
  if(card.model_version&&!['possessions-v1','possessions-v2','possessions-v3','possessions-v4','possessions-v5','possessions-v6','possessions-v7','possessions-v8','possessions-v9','possessions-v10','possessions-v11'].includes(card.model_version))throw new Error('Unsupported model version');
  if (slate.timezone !== 'America/Chicago' || card.iterations !== 10000 || !Array.isArray(card.columns)) throw new Error('Invalid simulation contract');
  if (slate.games.length !== card.games.length || new Set(card.games.map(g => g.event_id)).size !== card.games.length || new Set(slate.games.map(g => g.event_id)).size !== slate.games.length) throw new Error('Incomplete slate coverage');
  if(!['min','fgm','fga','tpm','tpa','ftm','fta','pts','reb','ast'].every(k=>card.columns.includes(k as typeof card.columns[number])))throw new Error('Missing display columns');
  const allowedDates = new Set(slate.date ? recentChicagoDates(slate.date) : []);
  const memberships = new Map<string, string>();
  for (const g of slate.games) {
    if (!allowedDates.has(g.date) || !Number.isFinite(Date.parse(g.start_time))) throw new Error('Invalid game date');
    const r = card.games.find(x => x.event_id === g.event_id);
    if (!r || r.away_team_id !== g.away.team_id || r.home_team_id !== g.home.team_id) throw new Error('Slate team mismatch');
    try { validateGame(r); } catch (error) {
      if (!(error instanceof InsufficientRosterError) || r.simulation_error !== error.message) throw error;
    }
    for (const p of r.players) {
      const key = `${g.date}\0${p.athlete_id}`;
      if (memberships.has(key) && memberships.get(key) !== p.team_id) throw new Error('Cross-team athlete membership');
      memberships.set(key, p.team_id);
    }
  }
  if (card.projection_context) {
    const ctx = card.projection_context;
    if (!Number.isInteger(ctx.active_season) || !ctx.season_label || typeof ctx.teams !== 'object' || typeof ctx.players !== 'object') {
      throw new Error('Invalid projection context');
    }
    for (const team of Object.values(ctx.teams)) {
      if (!team || !(team.games > 0) || typeof team.pace !== 'string') {
        throw new Error('Invalid team defense context');
      }
      const [paceVal, paceRank] = team.pace.split(',').map(Number);
      if (!Number.isFinite(paceVal) || !(paceRank >= 1)) throw new Error('Invalid team pace context');
    }
    for (const entry of Object.values(ctx.players)) {
      if (!entry || typeof entry.games !== 'string') throw new Error('Invalid player history context');
      if (entry.games) {
        for (const chunk of entry.games.split(';')) {
          const fields = chunk.split(',');
          if (fields.length < 22 || !Number.isFinite(Number(fields[6])) || !(Number(fields[6]) > 0)) {
            throw new Error('Invalid player game tuple');
          }
        }
      }
      if (entry.on_off) {
        const overall = entry.on_off.overall.split(',').map(Number);
        if (!(entry.on_off.games > 0) || overall.length !== 7 || !overall.every((x) => Number.isFinite(x) && x >= 0)) {
          throw new Error('Invalid player on/off summary');
        }
      }
    }
  }
}

// Operational expiry policy, not an assertion that injury information remains valid until expiry.
export const MAX_CARD_AGE_MS = 6 * 60 * 60 * 1000;
/** The one issue a visitor can wait out; every other issue means the files don't match. */
export const STALE_CARD = 'Stale rate card';
export function freshnessIssue(slate: Slate, card: RateCard, now: Date, health:RefreshHealth|null=null): string | null {
  try { validateGeneration(slate, card); } catch (e) { return e instanceof Error ? e.message : 'Invalid data'; }
  const age = now.getTime() - Date.parse(healthyCheck(health,card,now.getTime())??card.generated_at!);
  if (card.date !== chicagoDate(now) || age > Math.min(MAX_CARD_AGE_MS,freshnessBudget(slate,now)) || age < -300_000) return STALE_CARD;
  return null;
}
