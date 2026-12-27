function clone(value) {
  return JSON.parse(JSON.stringify(value ?? []));
}

function newId(prefix = 'proposal') {
  return `${prefix}-${globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random().toString(16).slice(2)}`}`;
}

/** Ensure legacy projects have a named proposal while keeping project.items as the active proposal. */
export function ensureProjectAlternatives(project) {
  if (!project || typeof project !== 'object') throw new TypeError('A project is required.');
  let changed = false;
  if (!Array.isArray(project.alternatives) || !project.alternatives.length) {
    project.alternatives = [{
      id:newId('proposal'), name:'Primary proposal',
      items:Array.isArray(project.items) ? project.items : []
    }];
    project.activeAlternativeId = project.alternatives[0].id;
    changed = true;
  }
  for (const proposal of project.alternatives) {
    if (!Array.isArray(proposal.items)) { proposal.items = []; changed = true; }
    if (typeof proposal.name !== 'string' || !proposal.name.trim()) { proposal.name = 'Untitled proposal'; changed = true; }
  }
  let active = project.alternatives.find((item) => item.id === project.activeAlternativeId);
  if (!active) {
    active = project.alternatives[0];
    project.activeAlternativeId = active.id;
    changed = true;
  }
  if (!Array.isArray(active.items)) {
    active.items = Array.isArray(project.items) ? project.items : [];
    changed = true;
  }
  project.items = active.items;
  if (!Array.isArray(project.roomLayouts)) { project.roomLayouts = []; changed = true; }
  return {project,changed};
}

export function syncActiveProposal(project) {
  ensureProjectAlternatives(project);
  const active = project.alternatives.find((item) => item.id === project.activeAlternativeId);
  active.items = project.items;
  return project;
}

export function activateProposal(project, proposalId) {
  syncActiveProposal(project);
  const target = project.alternatives.find((item) => item.id === proposalId);
  if (!target) return false;
  project.activeAlternativeId = target.id;
  project.items = target.items;
  return true;
}

export function createProposalAlternative(project, name, copyCurrent = true) {
  ensureProjectAlternatives(project);
  const cleanName = String(name || '').trim();
  if (!cleanName) throw new TypeError('Proposal alternative name is required.');
  if (project.alternatives.some((item) => item.name.toLowerCase() === cleanName.toLowerCase())) {
    throw new Error('An alternative with that name already exists in this project.');
  }
  const alternative = {
    id:newId('proposal'), name:cleanName,
    items:copyCurrent ? clone(project.items) : []
  };
  project.alternatives.push(alternative);
  project.activeAlternativeId = alternative.id;
  project.items = alternative.items;
  return alternative;
}

export function removeProposalAlternative(project, proposalId) {
  ensureProjectAlternatives(project);
  if (project.alternatives.length <= 1) return false;
  const index = project.alternatives.findIndex((item) => item.id === proposalId);
  if (index < 0) return false;
  const wasActive = project.activeAlternativeId === proposalId;
  project.alternatives.splice(index,1);
  if (wasActive) {
    const replacement = project.alternatives[0];
    project.activeAlternativeId = replacement.id;
    project.items = replacement.items;
  }
  return true;
}

/** Create an isolated, read-only export selection without changing the active proposal. */
export function getProposalExportSelection(project, proposalId) {
  if (!project || !Array.isArray(project.alternatives)) return null;
  const proposal = project.alternatives.find((item) => item.id === proposalId);
  if (!proposal || !Array.isArray(proposal.items)) return null;
  return {
    id:proposal.id,
    name:proposal.name,
    items:proposal.items.map((item) => ({
      ...item,
      artworkSnapshot:item.artworkSnapshot && typeof item.artworkSnapshot === 'object'
        ? {...item.artworkSnapshot,dimensions:item.artworkSnapshot.dimensions ? {...item.artworkSnapshot.dimensions} : null,rental:item.artworkSnapshot.rental ? {...item.artworkSnapshot.rental} : null}
        : item.artworkSnapshot
    }))
  };
}

/** Get or create the single acquisition proposal used by the application.
 * Legacy named projects are consolidated without discarding their saved items.
 */
export function getOrCreateProposalRecord(projects, { create = true } = {}) {
  if (!Array.isArray(projects)) throw new TypeError('A proposal collection is required.');
  let proposal = projects.find((item) => item?.name === 'Proposal') || projects[0] || null;
  let changed = false;
  if (!proposal && create) {
    proposal = {id:newId('proposal'),name:'Proposal',client:'',budgetCAD:null,brief:'',createdAt:new Date().toISOString(),items:[]};
    projects.push(proposal);
    changed = true;
  }
  if (!proposal) return {proposal:null,changed};
  if (proposal.name !== 'Proposal') { proposal.name = 'Proposal'; changed = true; }
  const ensured = ensureProjectAlternatives(proposal);
  changed ||= ensured.changed;
  const seen = new Set((proposal.items || []).map((item) => `${item.providerId || ''}:${item.artworkId || ''}`));
  for (const legacy of projects) {
    if (legacy === proposal || !legacy || typeof legacy !== 'object') continue;
    ensureProjectAlternatives(legacy);
    for (const item of legacy.items || []) {
      if (!item?.artworkId) continue;
      const key = `${item.providerId || item.artworkSnapshot?.providerId || ''}:${item.artworkId}`;
      if (seen.has(key)) continue;
      proposal.items.push(item);
      seen.add(key);
      changed = true;
    }
    if (Array.isArray(legacy.roomLayouts)) {
      const layouts = new Set((proposal.roomLayouts || []).map((layout) => layout.id));
      for (const layout of legacy.roomLayouts) {
        if (layout?.id && !layouts.has(layout.id)) {
          proposal.roomLayouts.push(layout);
          layouts.add(layout.id);
          changed = true;
        }
      }
    }
  }
  syncActiveProposal(proposal);
  return {proposal,changed};
}
