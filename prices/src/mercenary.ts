import { TradeError } from './errors.js';
import type { buildQuery, normalizeListing } from './trade.js';

type Query = ReturnType<typeof buildQuery>;
type Group = Query['query']['stats'][number];
type Skills = NonNullable<ReturnType<typeof normalizeListing>>['item']['mercenarySkills'];

/** Use a necessary subset; all omitted stat groups are checked against fetched skills. */
export function mercenaryCandidateQuery(query: Query): Query {
  if (query.query.stats.some(group => group.filters.some(filter =>
    !/^mercenary\.(skill|support)_\d+$/.test(filter.id) || filter.value !== undefined))) {
    throw new TradeError('UNSUPPORTED_CANDIDATE_VALIDATION', 'Candidate verification supports only Mercenary skill/support presence filters, without per-stat values.');
  }
  const groups = query.query.stats.filter(group => group.type === 'mercenary');
  if (!groups.length) throw new TradeError('UNSUPPORTED_CANDIDATE_VALIDATION', 'Candidate verification requires a Mercenary skill/support group.');
  if (groups.some(group => 'value' in group && group.value && (group.value.min ?? 0) < 2)) {
    throw new TradeError('UNSUPPORTED_CANDIDATE_VALIDATION', 'Candidate verification requires each bounded Mercenary group to have a minimum of at least two (skill plus support).');
  }
  const threshold = (group: Group) => 'value' in group && group.value ? group.value.min ?? 0 : group.filters.length;
  const primary = [...groups].sort((a, b) => threshold(b) - threshold(a) || b.filters.length - a.filters.length)[0]!;
  const stats = [primary];
  // Fixed AND support combinations are cheaper than broad threshold groups.
  // Keep small exclusions upstream when that simpler primary leaves room.
  if (threshold(primary) >= primary.filters.length) {
    let size = primary.filters.length;
    for (const group of query.query.stats.filter(group => group.type === 'not')) {
      if (size + group.filters.length <= 8) { stats.push(group); size += group.filters.length; }
    }
  }
  const support = groups.find(group => group.filters.length === 2 && threshold(group) >= 2)?.filters[1];
  if (support && !(threshold(primary) >= primary.filters.length && primary.filters.some(filter => filter.id === support.id))) {
    stats.push({ type: 'and', filters: [{ id: support.id }] });
  }
  return { ...query, query: { ...query.query, stats } };
}

/** Trade UI thresholds count the anchored skill plus matching support entries. */
export function matchesMercenaryQuery(query: Query, skills: Skills): boolean {
  if (!skills) return false;
  const presence = (id: string) => {
    const hash = Number(id.split('_').at(-1));
    return id.startsWith('mercenary.skill_') ? skills.some(skill => skill.hash === hash)
      : skills.some(skill => skill.supports?.some(support => support.hash === hash));
  };
  const within = (count: number, group: Group, defaultMin: number) => {
    const bounds = 'value' in group ? group.value : undefined;
    return count >= (bounds ? bounds.min ?? 0 : defaultMin) && count <= (bounds?.max ?? Infinity);
  };
  return query.query.stats.every(group => {
    if (group.type === 'mercenary') {
      const skillHash = Number(group.filters[0]!.id.split('_').at(-1));
      return skills.some(skill => skill.hash === skillHash && within(1 + group.filters.slice(1).filter(filter =>
        skill.supports?.some(support => support.hash === Number(filter.id.split('_').at(-1)))).length, group, group.filters.length));
    }
    const count = group.filters.filter(filter => presence(filter.id)).length;
    if (group.type === 'not') return count === 0;
    if (group.type === 'count') return within(count, group, 0);
    return count === group.filters.length;
  });
}
