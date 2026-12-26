import { chain } from '../middleware/chain.js';

export const postComment = chain(['requireLogin', 'limitBody'], request => `saved: ${request.body}`);
