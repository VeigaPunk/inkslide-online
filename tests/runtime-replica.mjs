// A close replica of OpenGame's GameRuntime simulate loop, so the harness can
// prove that `node cli/simulate.mjs` and the runtime VM agree byte for byte.
//
// Mirrored from game-projects.ts (GameRuntime + GameProjects.simulate):
//   - export declarations are stripped; their bodies stay plain declarations,
//   - a fresh node:vm context has no Math.random and no Date,
//   - an LCG is seeded from sha256('game-simulation').readUInt32LE(),
//   - setup(ctx, ['player-1']) runs once at tick 0,
//   - each tick sets ctx.tick/ctx.now and, when meta.serverTick is true, applies
//     { type: 'tick' } as player null before any route action,
//   - route actions active at that tick are applied in route order after the
//     tick, each with validateAction then applyAction and JSON.stringify(state),
//   - summarize(JSON.parse(JSON.stringify(state))) is read every tick,
//   - isGameOver(state).over stops the loop,
//   - every vm.runInContext call has the runtime's 50 ms timeout.

import { createHash } from 'node:crypto';
import vm from 'node:vm';

const PLAYER = 'player-1';
const DEFAULT_MAX_TICKS = 10000;
const MAX_ACTION_JSON = 8192; // the runtime's hard cap

function runtimeError(message) {
  return new Error(message);
}

// GameRuntime parses logic.js as a module and rewrites export declarations in
// place: `export const x = 1` becomes `const x = 1`, `export { a as b }` becomes
// `const b = a`. Imports, default exports, re-exports, Math.random and Date.now
// are rejected before anything runs.
export function stripExports(source) {
  const text = typeof source === 'string' ? source : String(source);
  if (/(^|[^\w$])require\s*\(/.test(text)) throw runtimeError('logic.js cannot import/require, Math.random or Date.now');
  if (/\bMath\s*\.\s*random\b/.test(text)) throw runtimeError('logic.js cannot import/require, Math.random or Date.now');
  if (/\bDate\s*\.\s*now\b/.test(text)) throw runtimeError('logic.js cannot import/require, Math.random or Date.now');
  if (/^\s*import\b/m.test(text)) throw runtimeError('logic.js cannot import/require, Math.random or Date.now');
  if (/^\s*export\s+default\b/m.test(text) || /^\s*export\s*\*/m.test(text)) throw runtimeError('Use the six named logic exports');

  let out = text.replace(/^([ \t]*)export[ \t]+(?=(?:async[ \t]+)?(?:const|let|var|function|class)\b)/gm, '$1');
  out = out.replace(/^[ \t]*export[ \t]*\{([^}]*)\}[ \t]*;?[ \t]*$/gm, (match, body) => {
    const lines = [];
    for (const part of body.split(',')) {
      const name = part.trim();
      if (!name) continue;
      const bits = name.split(/\s+as\s+/);
      const local = bits[0].trim();
      const exported = (bits[1] || bits[0]).trim();
      if (exported !== local) lines.push(`const ${exported} = ${local};`);
    }
    return lines.join('\n');
  });
  if (/^[ \t]*export\b/m.test(out)) throw runtimeError('Unsupported export declaration in logic.js');
  return out;
}

// GameRuntime.validateSimulationRoute, in miniature.
function normalizeRoute(route) {
  if (!Array.isArray(route) || route.length > 1000) throw runtimeError('Simulation route must contain at most 1000 steps');
  const steps = [];
  const edges = new Map();
  for (const step of route) {
    if (!step || !Number.isInteger(step.fromTick) || !Number.isInteger(step.toTick)) throw runtimeError('Route ticks must be inclusive integers within 1–10000');
    if (step.fromTick < 1 || step.toTick < step.fromTick || step.toTick > 10000) throw runtimeError('Route ticks must be inclusive integers within 1–10000');
    if (!step.action || typeof step.action !== 'object' || Array.isArray(step.action)) throw runtimeError('Simulation action must be a JSON object');
    const json = JSON.stringify(step.action);
    if (!json || json.length > MAX_ACTION_JSON) throw runtimeError('Simulation actions must be JSON objects under 8 KiB');
    steps.push({ fromTick: step.fromTick, toTick: step.toTick, action: JSON.parse(json) });
    edges.set(step.fromTick, (edges.get(step.fromTick) ?? 0) + 1);
    edges.set(step.toTick + 1, (edges.get(step.toTick + 1) ?? 0) - 1);
  }
  let active = 0;
  for (const tick of [...edges.keys()].sort((a, b) => a - b)) {
    active += edges.get(tick);
    if (active > 16) throw runtimeError('At most 16 simulation actions per player per tick');
  }
  return steps;
}

export function simulateLikeOpenGame(logicSource, route, maxTicks = DEFAULT_MAX_TICKS) {
  const source = stripExports(logicSource);
  const steps = normalizeRoute(route);
  const limit = Number.isInteger(maxTicks) && maxTicks > 0 ? maxTicks : DEFAULT_MAX_TICKS;

  const context = vm.createContext(Object.create(null), {
    codeGeneration: { strings: false, wasm: false },
    microtaskMode: 'afterEvaluate',
  });
  const run = code => vm.runInContext(code, context, { timeout: 50 });
  const hash = createHash('sha256').update('game-simulation').digest().readUInt32LE();

  run(
    '"use strict"; Math.random=undefined; globalThis.Date=undefined; '
    + `let seed=${hash}; const ctx={tick:0,now:0,random(){seed=(Math.imul(seed,1664525)+1013904223)>>>0;return seed/4294967296;}}; let state; `
    + `${source}\nif([setup,validateAction,applyAction,isGameOver,viewFor].some(f=>typeof f!=='function'))throw Error('Invalid logic functions');`,
  );

  const meta = JSON.parse(run('JSON.stringify(meta)'));
  if (!meta || typeof meta !== 'object') throw runtimeError('Invalid logic meta');
  if (meta.tickRate == null) meta.tickRate = 20;
  if (!Number.isFinite(meta.tickRate) || meta.tickRate < 1 || meta.tickRate > 60) throw runtimeError('tickRate must be 1–60 Hz');

  run(`state=setup(ctx,${JSON.stringify([PLAYER])}); if(state===undefined || state?.then)throw Error('setup must return synchronous state'); JSON.stringify(state);`);

  const serverTick = meta.serverTick === true;
  let summary = null;
  for (let tick = 1; tick <= limit; tick++) {
    const now = tick * 1000 / meta.tickRate;
    const tickAction = serverTick ? " state=applyAction(state,null,{type:'tick'},ctx);" : '';
    run(`ctx.tick=${tick};ctx.now=${now};${tickAction}`);

    for (const step of steps) {
      if (tick < step.fromTick || tick > step.toTick) continue;
      const actionJson = JSON.stringify(step.action);
      run(
        `{const action=JSON.parse(${JSON.stringify(actionJson)}); `
        + `const valid=validateAction(state,${JSON.stringify(PLAYER)},action,ctx); if(typeof valid!=='boolean')throw Error('validateAction must return boolean'); `
        + `if(valid){state=applyAction(state,${JSON.stringify(PLAYER)},action,ctx); if(state===undefined || state?.then)throw Error('applyAction must return synchronous state'); JSON.stringify(state);}}`,
      );
    }

    summary = JSON.parse(run(
      `JSON.stringify(typeof summarize==='function'?summarize(JSON.parse(JSON.stringify(state))):viewFor(state,${JSON.stringify(PLAYER)},ctx))`,
    ));
    const over = JSON.parse(run('JSON.stringify(isGameOver(state,ctx))'));
    if (over && over.over) break;
  }
  return summary;
}
