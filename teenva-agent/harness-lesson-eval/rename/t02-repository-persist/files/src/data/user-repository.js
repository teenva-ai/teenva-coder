import { Repository } from './repository.js';

export class UserRepository extends Repository {
	save(user) {
		return super.save({ ...user, email: user.email.toLowerCase() });
	}
}
