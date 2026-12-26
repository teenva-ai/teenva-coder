const sum = items => items.reduce((total, item) => total + item.price * item.count, 0);

export const getters = {
	cartTotal: state => sum(state.cart),
	wishlistTotal: state => sum(state.wishlist),
	cartCount: state => state.cart.length,
};
