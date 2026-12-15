/**
 * File-based proposal store. Phase 11 + augmentation (labels, enrich, external_ref) + human evaluation.
 * Stores proposals in data_dir/hub_proposals.json.
 */

import fs from 'fs';
import path from 'path';
import { randomUUID } from 'crypto';

import { notePathMatchesPrefix, normalizePathPrefix } from '../lib/write.mjs';
import { normalizeExternalRef } from '../lib/muse-thin-bridge.mjs';
import { applyPersonalSelfApplyEvaluationE1 } from '../lib/hub-proposal-personal-self-apply.mjs';

const FILENAME = 'hub_proposals.json';

export function getProposalsPath(dataDir) {
  return path.join(dataDir, FILENAME);
}

function loadProposals(dataDir) {
  const filePath = getProposalsPath(dataDir);
  if (!fs.existsSync(filePath)) return [];
  try {
    const raw = fs.readFileSync(filePath, 'utf8');
    return JSON.parse(raw);
  } catch (_) {
    return [];
  }
}

function saveProposals(dataDir, proposals) {
  const filePath = getProposalsPath(dataDir);
  const dir = path.dirname(filePath);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(filePath, JSON.stringify(proposals, null, 2), 'utf8');
}

function normalizeLabels(v) {
  if (!Array.isArray(v)) return [];
  return [...new Set(v.map((x) => String(x).trim()).filter(Boolean))].slice(0, 32);
}

function normalizeSource(v) {
  if (v == null || typeof v !== 'string') return undefined;
  const s = v.trim();
  if (!s) return undefined;
  return s.slice(0, 64);
}

/**
 * Effective evaluation status for gate logic (missing → none).
 * @param {object} p
 * @returns {string}
 */
export function getEvaluationStatus(p) {
  const s = p?.evaluation_status;
  if (s == null || s === '') return 'none';
  return String(s);
}

/**
 * Merge rubric template with client checklist toggles.
 * @param {{ id: string, label: string }[]} rubricItems
 * @param {unknown} clientChecklist - array of { id, passed? }
 * @returns {{ id: string, label: string, passed: boolean }[]}
 */
export function mergeEvaluationChecklist(rubricItems, clientChecklist) {
  const byId = new Map();
  if (Array.isArray(clientChecklist)) {
    for (const row of clientChecklist) {
      if (!row || typeof row !== 'object') continue;
      const id = typeof row.id === 'string' ? row.id.trim() : '';
      if (!id) continue;
      byId.set(id, Boolean(row.passed));
    }
  }
  const out = (rubricItems || []).map(({ id, label }) => ({
    id,
    label,
    passed: byId.has(id) ? byId.get(id) : false,
  }));
  return out;
}

/**
 * @param {string} dataDir
 * @param {{
 *   status?: string,
 *   vault_id?: string,
 *   limit?: number,
 *   offset?: number,
 *   label?: string,
 *   source?: string,
 *   path_prefix?: string,
 *   evaluation_status?: string,
 * }} options
 * @returns {{ proposals: object[], total: number }}
 */
export function listProposals(dataDir, options = {}) {
  const all = loadProposals(dataDir);
  let list = all;
  if (options.status) list = list.filter((p) => p.status === options.status);
  if (options.vault_id != null) {
    list = list.filter((p) => (p.vault_id ?? 'default') === options.vault_id);
  }
  if (options.source && String(options.source).trim()) {
    const src = String(options.source).trim();
    list = list.filter((p) => (p.source || '') === src);
  }
  if (options.label && String(options.label).trim()) {
    const want = String(options.label).trim().toLowerCase();
    list = list.filter((p) => {
      const labels = Array.isArray(p.labels) ? p.labels : [];
      return labels.some((l) => String(l).toLowerCase() === want);
    });
  }
  if (options.path_prefix && String(options.path_prefix).trim()) {
    let prefixNorm;
    try {
      prefixNorm = normalizePathPrefix(options.path_prefix);
    } catch {
      prefixNorm = null;
    }
    if (prefixNorm) {
      list = list.filter((p) => notePathMatchesPrefix(p.path, prefixNorm));
    }
  }
  if (options.evaluation_status && String(options.evaluation_status).trim()) {
    const want = String(options.evaluation_status).trim();
    list = list.filter((p) => getEvaluationStatus(p) === want);
  }
  if (options.review_queue && String(options.review_queue).trim()) {
    const want = String(options.review_queue).trim();
    list = list.filter((p) => (p.review_queue || '') === want);
  }
  if (options.review_severity && String(options.review_severity).trim()) {
    const want = String(options.review_severity).trim();
    list = list.filter((p) => (p.review_severity || '') === want);
  }
  const total = list.length;
  const offset = Math.max(0, options.offset ?? 0);
  const limit = Math.max(1, Math.min(options.limit ?? 50, 100));
  list = list.slice(offset, offset + limit).map((p) => ({ ...p, evaluation_status: getEvaluationStatus(p) }));
  return { proposals: list, total };
}

/**
 * @param {string} dataDir
 * @param {string} id
 */
export function getProposal(dataDir, id) {
  const all = loadProposals(dataDir);
  const p = all.find((pr) => pr.proposal_id === id) ?? null;
  if (!p) return null;
  return { ...p, evaluation_status: getEvaluationStatus(p) };
}

/**
 * @param {string} dataDir
 * @param {{
 *   path?: string,
 *   body?: string,
 *   frontmatter?: object,
 *   intent?: string,
 *   base_state_id?: string,
 *   external_ref?: string,
 *   vault_id?: string,
 *   proposed_by?: string,
 *   labels?: string[],
 *   source?: string,
 *   evaluationRequired?: boolean,
 *   evaluationForcedPending?: boolean,
 *   review_queue?: string,
 *   review_severity?: 'standard'|'elevated',
 *   auto_flag_reasons?: string[],
 *   session_bound?: boolean,
 *   flow_meta?: { kind: string, base_version: string|null, base_state_id: string },
 *   capture_meta?: { proposal_kind: string, candidate_id: string, confirmed_scope?: string, merge_into_flow_id?: string|null },
 *   task_meta?: { record_kind: string, proposal_kind: string, task_id?: string|null, loop_id?: string|null, occurrence_key?: string|null, cascade_task_ids?: string[] },
 * }} input
 */
export function createProposal(dataDir, input) {
  const all = loadProposals(dataDir);
  const vaultId = typeof input.vault_id === 'string' && input.vault_id.trim() ? input.vault_id.trim() : 'default';
  const source = normalizeSource(input.source);
  const idempotencyKey =
    typeof input.idempotency_key === 'string' ? input.idempotency_key.trim().slice(0, 128) : '';
  const pathValue = typeof input.path === 'string' ? input.path : '';
  const bodyValue = input.body ?? '';
  const baseValue = input.base_state_id != null ? String(input.base_state_id) : '';
  const intentValue = input.intent != null ? String(input.intent) : '';
  if (source === 'note_map') {
    const author = typeof input.proposed_by === 'string' ? input.proposed_by.trim() : '';
    const existing = all.find((row) => {
      if (!row || row.status !== 'proposed' || row.source !== 'note_map') return false;
      if ((row.vault_id || 'default') !== vaultId) return false;
      if (String(row.proposed_by || '') !== author) return false;
      if (idempotencyKey || row.idempotency_key) return row.idempotency_key === idempotencyKey;
      return row.path === pathValue
        && (row.body || '') === bodyValue
        && String(row.base_state_id || '') === baseValue
        && String(row.intent || '') === intentValue;
    });
    if (existing) return existing;
  }
  const now = new Date().toISOString();
  const proposedBy =
    typeof input.proposed_by === 'string' && input.proposed_by.trim() ? input.proposed_by.trim() : undefined;
  const ext =
    input.external_ref != null && String(input.external_ref).trim()
      ? String(input.external_ref).trim().slice(0, 512)
      : '';
  const needPending = Boolean(input.evaluationRequired || input.evaluationForcedPending);
  const evaluation_status = needPending ? 'pending' : 'none';
  const rq =
    input.review_queue != null && String(input.review_queue).trim()
      ? String(input.review_queue).trim().slice(0, 64)
      : undefined;
  const rs =
    input.review_severity === 'elevated' || input.review_severity === 'standard'
      ? input.review_severity
      : undefined;
  const afr = Array.isArray(input.auto_flag_reasons)
    ? input.auto_flag_reasons.map((x) => String(x).slice(0, 256)).filter(Boolean).slice(0, 32)
    : [];
  const proposal = {
    proposal_id: randomUUID(),
    path: input.path || `inbox/proposal-${Date.now()}.md`,
    status: 'proposed',
    vault_id: vaultId,
    intent: input.intent ?? undefined,
    base_state_id: input.base_state_id ?? undefined,
    external_ref: ext || undefined,
    body: input.body ?? '',
    frontmatter: input.frontmatter ?? {},
    labels: normalizeLabels(input.labels),
    source,
    ...(idempotencyKey ? { idempotency_key: idempotencyKey } : {}),
    suggested_labels: [],
    assistant_notes: undefined,
    assistant_model: undefined,
    assistant_at: undefined,
    assistant_suggested_frontmatter: undefined,
    evaluation_status,
    evaluation_grade: undefined,
    evaluation_checklist: undefined,
    evaluation_comment: undefined,
    evaluated_by: undefined,
    evaluated_at: undefined,
    evaluation_waiver: undefined,
    ...(rq && { review_queue: rq }),
    ...(rs && { review_severity: rs }),
    ...(afr.length ? { auto_flag_reasons: afr } : {}),
    ...(input.flow_meta && typeof input.flow_meta === 'object'
      ? {
          flow_meta: {
            kind: String(input.flow_meta.kind || 'new').slice(0, 16),
            base_version:
              input.flow_meta.base_version != null ? String(input.flow_meta.base_version).slice(0, 32) : null,
            base_state_id: String(input.flow_meta.base_state_id || '').slice(0, 96),
          },
        }
      : {}),
    ...(input.capture_meta && typeof input.capture_meta === 'object'
      ? {
          capture_meta: {
            proposal_kind: String(input.capture_meta.proposal_kind || '').slice(0, 32),
            candidate_id: String(input.capture_meta.candidate_id || '').slice(0, 48),
            confirmed_scope:
              input.capture_meta.confirmed_scope != null
                ? String(input.capture_meta.confirmed_scope).slice(0, 16)
                : undefined,
            merge_into_flow_id:
              input.capture_meta.merge_into_flow_id != null
                ? String(input.capture_meta.merge_into_flow_id).slice(0, 80)
                : null,
          },
        }
      : {}),
    ...(input.delegation_meta && typeof input.delegation_meta === 'object'
      ? {
          delegation_meta: {
            record_kind: String(input.delegation_meta.record_kind || '').slice(0, 32),
            agent_id:
              input.delegation_meta.agent_id != null
                ? String(input.delegation_meta.agent_id).slice(0, 64)
                : undefined,
            consent_id:
              input.delegation_meta.consent_id != null
                ? String(input.delegation_meta.consent_id).slice(0, 64)
                : undefined,
          },
        }
      : {}),
    ...(input.task_meta && typeof input.task_meta === 'object'
      ? {
          task_meta: {
            record_kind: String(input.task_meta.record_kind || 'task').slice(0, 32),
            proposal_kind: String(input.task_meta.proposal_kind || '').slice(0, 32),
            task_id:
              input.task_meta.task_id != null ? String(input.task_meta.task_id).slice(0, 64) : null,
            loop_id:
              input.task_meta.loop_id != null ? String(input.task_meta.loop_id).slice(0, 64) : null,
            occurrence_key:
              input.task_meta.occurrence_key != null
                ? String(input.task_meta.occurrence_key).slice(0, 64)
                : null,
            ...(Array.isArray(input.task_meta.cascade_task_ids)
              ? {
                  cascade_task_ids: input.task_meta.cascade_task_ids
                    .map((id) => String(id).slice(0, 64))
                    .slice(0, 500),
                }
              : {}),
          },
        }
      : {}),
    ...(input.media_meta && typeof input.media_meta === 'object'
      ? {
          media_meta: {
            record_kind: String(input.media_meta.record_kind || '').slice(0, 32),
            proposal_kind: String(input.media_meta.proposal_kind || '').slice(0, 32),
            attachment_id: String(input.media_meta.attachment_id || '').slice(0, 80),
            connector_id:
              input.media_meta.connector_id != null
                ? String(input.media_meta.connector_id).slice(0, 32)
                : null,
            consent_id:
              input.media_meta.consent_id != null
                ? String(input.media_meta.consent_id).slice(0, 32)
                : null,
            note_ref:
              input.media_meta.note_ref != null
                ? String(input.media_meta.note_ref).slice(0, 280)
                : null,
          },
        }
      : {}),
    review_hints: undefined,
    review_hints_at: undefined,
    review_hints_model: undefined,
    ...(proposedBy && { proposed_by: proposedBy }),
    created_at: now,
    updated_at: now,
  };
  // HOSTED-WRITE-EVAL E1 — after severity/auto-flag fields are set (post-trigger).
  // T5: Tasks/Media/Flow self-pass when session_bound + fingerprint hold.
  const withE1 = applyPersonalSelfApplyEvaluationE1(proposal, {
    evaluatedBy: proposedBy,
    evaluatedAt: now,
    sessionBound: input.session_bound === true,
    authorActorId: proposedBy,
  });
  const finalProposal =
    withE1.evaluation_status === 'passed'
      ? {
          ...proposal,
          evaluation_status: 'passed',
          evaluated_by: withE1.evaluated_by,
          evaluated_at: withE1.evaluated_at,
        }
      : proposal;
  all.push(finalProposal);
  saveProposals(dataDir, all);
  return finalProposal;
}

/**
 * Approve / discard. When approving with a waiver, pass `extras.evaluation_waiver`.
 * @param {string} dataDir
 * @param {string} id
 * @param {'approved'|'discarded'} status
 * @param {{ evaluation_waiver?: { by: string, at: string, reason: string }, external_ref?: string }} [extras]
 * @returns {object|null} Updated proposal or null
 */
export function updateProposalStatus(dataDir, id, status, extras = {}) {
  const all = loadProposals(dataDir);
  const idx = all.findIndex((p) => p.proposal_id === id);
  if (idx === -1) return null;
  const now = new Date().toISOString();
  let next = { ...all[idx], status, updated_at: now };
  if (status === 'approved' && extras.evaluation_waiver) {
    next = { ...next, evaluation_waiver: extras.evaluation_waiver };
  }
  if (status === 'approved' && extras.external_ref != null) {
    const ref = normalizeExternalRef(extras.external_ref);
    if (ref) next = { ...next, external_ref: ref };
  }
  all[idx] = next;
  saveProposals(dataDir, all);
  return all[idx];
}

const OUTCOME_TO_STATUS = {
  pass: 'passed',
  fail: 'failed',
  needs_changes: 'needs_changes',
};

/**
 * @param {string} dataDir
 * @param {string} id
 * @param {{
 *   outcome: string,
 *   evaluation_checklist: { id: string, label: string, passed: boolean }[],
 *   evaluation_grade?: string,
 *   evaluation_comment?: string,
 *   evaluated_by: string,
 * }} payload
 * @returns {{ ok: true, proposal: object } | { ok: false, error: string, code: string }}
 */
export function submitProposalEvaluation(dataDir, id, payload) {
  const all = loadProposals(dataDir);
  const idx = all.findIndex((p) => p.proposal_id === id);
  if (idx === -1) return { ok: false, error: 'Proposal not found', code: 'NOT_FOUND' };
  const p = all[idx];
  if (p.status !== 'proposed') {
    return { ok: false, error: 'Can only evaluate proposed proposals', code: 'BAD_REQUEST' };
  }
  const rawOutcome = String(payload.outcome || '')
    .trim()
    .toLowerCase()
    .replace(/-/g, '_');
  const evaluation_status = OUTCOME_TO_STATUS[rawOutcome];
  if (!evaluation_status) {
    return { ok: false, error: 'outcome must be pass, fail, or needs_changes', code: 'BAD_REQUEST' };
  }
  const comment = payload.evaluation_comment != null ? String(payload.evaluation_comment).trim() : '';
  if ((evaluation_status === 'failed' || evaluation_status === 'needs_changes') && comment.length < 1) {
    return { ok: false, error: 'comment is required for fail and needs_changes', code: 'BAD_REQUEST' };
  }
  const checklist = Array.isArray(payload.evaluation_checklist) ? payload.evaluation_checklist : [];
  if (evaluation_status === 'passed' && checklist.length > 0) {
    const allPass = checklist.every((c) => c && c.passed === true);
    if (!allPass) {
      return { ok: false, error: 'All checklist items must pass for a pass outcome', code: 'BAD_REQUEST' };
    }
  }
  const grade =
    payload.evaluation_grade != null && String(payload.evaluation_grade).trim()
      ? String(payload.evaluation_grade).trim().slice(0, 32)
      : undefined;
  const now = new Date().toISOString();
  const evaluated_by =
    typeof payload.evaluated_by === 'string' && payload.evaluated_by.trim()
      ? payload.evaluated_by.trim().slice(0, 512)
      : 'unknown';
  all[idx] = {
    ...p,
    evaluation_status,
    evaluation_grade: grade,
    evaluation_checklist: checklist,
    evaluation_comment: comment || undefined,
    evaluated_by,
    evaluated_at: now,
    updated_at: now,
  };
  saveProposals(dataDir, all);
  return { ok: true, proposal: all[idx] };
}

/**
 * Whether approve is allowed without waiver (evaluation satisfied).
 * @param {object} proposal
 */
export function evaluationAllowsApprove(proposal) {
  const es = getEvaluationStatus(proposal);
  return es === 'none' || es === 'passed';
}

/**
 * Tier-2 assistant fields (feature-flagged route).
 * @param {string} dataDir
 * @param {string} id
 * @param {{
 *   assistant_notes: string,
 *   assistant_model: string,
 *   suggested_labels?: string[],
 *   assistant_suggested_frontmatter?: Record<string, unknown>,
 * }} fields
 * @returns {object|null}
 */
export function updateProposalEnrichment(dataDir, id, fields) {
  const all = loadProposals(dataDir);
  const idx = all.findIndex((p) => p.proposal_id === id);
  if (idx === -1) return null;
  const now = new Date().toISOString();
  const sug = normalizeLabels(fields.suggested_labels ?? []);
  const fm = fields.assistant_suggested_frontmatter;
  const nextFm =
    fm && typeof fm === 'object' && !Array.isArray(fm) && Object.keys(fm).length > 0 ? { ...fm } : undefined;
  all[idx] = {
    ...all[idx],
    assistant_notes: fields.assistant_notes,
    assistant_model: fields.assistant_model,
    assistant_at: now,
    suggested_labels: sug.length ? sug : all[idx].suggested_labels || [],
    ...(Object.prototype.hasOwnProperty.call(fields, 'assistant_suggested_frontmatter')
      ? { assistant_suggested_frontmatter: nextFm }
      : {}),
    updated_at: now,
  };
  saveProposals(dataDir, all);
  return all[idx];
}

/**
 * Optional async LLM review hints (never merge authority).
 * @param {string} dataDir
 * @param {string} id
 * @param {{ review_hints: string, review_hints_model: string }} fields
 * @returns {object|null}
 */
export function updateProposalReviewHints(dataDir, id, fields) {
  const all = loadProposals(dataDir);
  const idx = all.findIndex((p) => p.proposal_id === id);
  if (idx === -1) return null;
  const now = new Date().toISOString();
  all[idx] = {
    ...all[idx],
    review_hints: fields.review_hints,
    review_hints_model: fields.review_hints_model,
    review_hints_at: now,
    updated_at: now,
  };
  saveProposals(dataDir, all);
  return all[idx];
}

/**
 * Discard proposals in "proposed" state whose path is under path_prefix in the given vault.
 * @param {string} dataDir
 * @param {{ vault_id?: string, path_prefix: string }} opts
 * @returns {number} count discarded
 */
export function discardProposalsUnderPathPrefix(dataDir, opts) {
  const pathPrefixRaw = opts && opts.path_prefix != null ? String(opts.path_prefix) : '';
  const prefixNorm = normalizePathPrefix(pathPrefixRaw);
  const vid = opts.vault_id != null && String(opts.vault_id).trim() ? String(opts.vault_id).trim() : 'default';
  const all = loadProposals(dataDir);
  const now = new Date().toISOString();
  let n = 0;
  const next = all.map((p) => {
    if (p.status !== 'proposed') return p;
    const pv = p.vault_id != null && String(p.vault_id).trim() ? String(p.vault_id).trim() : 'default';
    if (pv !== vid) return p;
    if (!notePathMatchesPrefix(p.path, prefixNorm)) return p;
    n += 1;
    return { ...p, status: 'discarded', updated_at: now };
  });
  saveProposals(dataDir, next);
  return n;
}

/**
 * Discard proposals in "proposed" state whose path is in the given set (exact match, vault-relative forward slashes).
 * @param {string} dataDir
 * @param {{ vault_id?: string, paths: string[] }} opts
 * @returns {number} count discarded
 */
export function discardProposalsAtPaths(dataDir, opts) {
  const vid = opts.vault_id != null && String(opts.vault_id).trim() ? String(opts.vault_id).trim() : 'default';
  const set = new Set((opts.paths || []).map((p) => String(p).replace(/\\/g, '/')));
  if (set.size === 0) return 0;
  const all = loadProposals(dataDir);
  const now = new Date().toISOString();
  let n = 0;
  const next = all.map((p) => {
    if (p.status !== 'proposed') return p;
    const pv = p.vault_id != null && String(p.vault_id).trim() ? String(p.vault_id).trim() : 'default';
    if (pv !== vid) return p;
    const normPath = String(p.path || '').replace(/\\/g, '/');
    if (!set.has(normPath)) return p;
    n += 1;
    return { ...p, status: 'discarded', updated_at: now };
  });
  saveProposals(dataDir, next);
  return n;
}

export function removeProposalsForVault(dataDir, vaultId) {
  const vid = String(vaultId || '').trim();
  if (!vid) return 0;
  const all = loadProposals(dataDir);
  const next = all.filter((p) => {
    const pv = p.vault_id != null && String(p.vault_id).trim() ? String(p.vault_id).trim() : 'default';
    return pv !== vid;
  });
  const removed = all.length - next.length;
  if (removed > 0) saveProposals(dataDir, next);
  return removed;
}

/**
 * Record OD-4 cascade task ids on an approved task proposal's task_meta (audit).
 *
 * @param {string} dataDir
 * @param {string} proposalId
 * @param {string[]} cascadeTaskIds
 * @returns {object|null}
 */
export function patchProposalTaskMetaCascade(dataDir, proposalId, cascadeTaskIds) {
  const all = loadProposals(dataDir);
  const idx = all.findIndex((p) => p.proposal_id === proposalId);
  if (idx === -1) return null;
  const meta = all[idx].task_meta && typeof all[idx].task_meta === 'object' ? all[idx].task_meta : {};
  all[idx] = {
    ...all[idx],
    task_meta: {
      ...meta,
      cascade_task_ids: cascadeTaskIds.map((id) => String(id).slice(0, 64)).slice(0, 500),
    },
    updated_at: new Date().toISOString(),
  };
  saveProposals(dataDir, all);
  return all[idx];
}
