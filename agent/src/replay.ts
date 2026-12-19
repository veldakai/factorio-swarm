// Replay: a Model that answers from a model sidecar (AGENT.model.jsonl), so a recorded run can be fed back through the
// loop and driver with a fake player at no cost. It refuses a request that differs from the recorded one.
import fs from 'node:fs';
import { ModelError, type Model, type ModelRequest, type ModelResponse } from './model.ts';
import { requestHash, type ModelRecord } from './trace.ts';

/** The records of a sidecar file, in order. */
export function loadModelRecords(file: string): ModelRecord[] {
  return fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as ModelRecord);
}

/**
 * Answers each call with the next recorded response. Throws ModelError('script') when the request hash differs
 * (the prompt, tools or a tool result changed) or the recording has run out.
 */
export function replayModel(records: ModelRecord[], id = 'replay'): Model {
  let i = 0;
  return {
    id,
    async call(req: ModelRequest): Promise<ModelResponse> {
      const r = records[i++];
      if (!r) throw new ModelError('script', `replay: the recording has only ${records.length} calls`);
      const hash = requestHash(req);
      if (hash !== r.request.hash) throw new ModelError('script', `replay: call ${i} differs from the recording (request ${hash}, recorded ${r.request.hash})`);
      return r.response;
    },
  };
}

