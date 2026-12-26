import { Repository } from './repository.js';

export class UserRepository extends Repository {
	persist(user) {
		return super.persist({ ...user, email: user.email.toLowerCase() });
	}
}
