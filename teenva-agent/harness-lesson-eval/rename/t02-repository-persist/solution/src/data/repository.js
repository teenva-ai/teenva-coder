export class Repository {
	constructor(store) {
		this.store = store;
	}

	load(id) {
		return this.store.get(id);
	}

	persist(entity) {
		this.store.set(entity.id, { ...entity });
		return entity.id;
	}

	saveAll(entities) {
		return entities.map(entity => this.persist(entity));
	}
}
