import { chain } from '../middleware/chain.js';

export const postComment = chain(['requireAuth', 'limitBody'], request => `saved: ${request.body}`);
