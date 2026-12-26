import { renderBadgeList } from '../components/index.js';

export const tagsPage = tags => renderBadgeList([...tags].sort());
