/**
 * Regex search off the page: an expression that backtracks without end
 * (`/(a+)+$/`) only ties up this worker, which the page stops after a delay.
 * The documents are sent once per change of the index, then each search names
 * only its expression.
 */
import { searchDocumentsRegex } from '../services/regexSearch';
import type { SearchDocument } from '../types';
import type { RegexWorkerRequest, RegexWorkerResponse } from '../services/regexSearchRunner';

let docs: SearchDocument[] = [];

self.onmessage = (event: MessageEvent<RegexWorkerRequest>) => {
  const request = event.data;
  if (request.type === 'docs') {
    docs = request.docs;
    return;
  }
  const results = searchDocumentsRegex(docs, new RegExp(request.source, request.flags), request.limit);
  self.postMessage({ id: request.id, results } satisfies RegexWorkerResponse);
};
