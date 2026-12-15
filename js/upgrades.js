// Refits: after each cleared wave the pilot picks one of three. A run's ship is the base def with its picks applied.

const mul = (o, k, f) => { o[k] *= f; };

export const UPGRADES = [
  { id: 'coil', kind: 'rail', name: 'Rail Coil', max: 2, text: 'Railgun charges 25% faster', apply: d => mul(d.rail, 'charge', 0.75) },
  { id: 'slug', kind: 'rail', name: 'Heavy Slug', max: 3, text: 'Railgun damage +40%', apply: d => mul(d.rail, 'dmg', 1.4) },
  { id: 'cycler', kind: 'rail', name: 'Cycler', max: 2, text: 'Railgun cooldown −28%', apply: d => mul(d.rail, 'cool', 0.72) },
  { id: 'arc', kind: 'rail', name: 'Arc Slug', max: 2, text: 'Rail hits burst, killing swarm motes within 70 m', apply: d => { d.rail.arc = (d.rail.arc || 0) + 70; } },
  { id: 'feed', kind: 'gun', name: 'Rapid Feed', max: 3, text: 'Cannon fires 20% faster', apply: d => { mul(d.gun, 'rate', 1.2); mul(d.gun, 'heat', 0.9); } },
  { id: 'rounds', kind: 'gun', name: 'Dense Rounds', max: 3, text: 'Cannon damage +25%', apply: d => mul(d.gun, 'dmg', 1.25) },
  { id: 'sink', kind: 'gun', name: 'Heat Sink', max: 2, text: 'Cannon heats 30% slower and cools faster', apply: d => { mul(d.gun, 'heat', 0.7); mul(d.gun, 'cool', 1.3); } },
  { id: 'capacitor', kind: 'def', name: 'Capacitor', max: 3, text: 'Shield +30', apply: d => { d.shield += 30; } },
  { id: 'emitter', kind: 'def', name: 'Fast Emitter', max: 2, text: 'Shield recovers sooner and 40% faster', apply: d => { d.shieldDelay = Math.max(1.5, d.shieldDelay - 1.3); mul(d, 'shieldRegen', 1.4); } },
  { id: 'plating', kind: 'def', name: 'Plating', max: 3, text: 'Hull +35', apply: d => { d.hull += 35; } },
  { id: 'nanites', kind: 'def', name: 'Nanites', max: 2, text: 'Hull mends 1.2 per second while the shield is full', apply: d => { d.hullRegen = (d.hullRegen || 0) + 1.2; } },
  { id: 'burner', kind: 'fly', name: 'Afterburner', max: 2, text: 'Boost lasts 35% longer and refills faster', apply: d => { mul(d, 'boostDrain', 0.74); mul(d, 'boostRegen', 1.35); } },
  { id: 'vanes', kind: 'fly', name: 'Vector Vanes', max: 2, text: 'Turn 12% faster, strafe 40% harder', apply: d => { mul(d, 'turn', 1.12); mul(d, 'strafe', 1.4); } },
  { id: 'nerve', kind: 'fly', name: 'Nerve', max: 1, text: 'Near misses restore 25 shield and refill boost', apply: d => { d.nerve = 25; } },
];
const BY = Object.fromEntries(UPGRADES.map(u => [u.id, u]));

export function buildDef(base, picks) {
  const d = { ...base, gun: { ...base.gun }, rail: { ...base.rail } };
  for (const id of picks) BY[id].apply(d);
  return d;
}

// three different refits the ship can still take, at least two kinds among them
export function offer(picks) {
  const count = id => picks.filter(p => p === id).length;
  const pool = UPGRADES.filter(u => count(u.id) < u.max);
  for (let tries = 0; tries < 20; tries++) {
    const a = pool.slice().sort(() => Math.random() - 0.5).slice(0, 3);
    if (new Set(a.map(u => u.kind)).size >= 2 || tries === 19) return a.map(u => ({ ...u, level: count(u.id) + 1 }));
  }
}
export const ROMAN = ['', 'I', 'II', 'III', 'IV'];
