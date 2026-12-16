// Test adapter for an already authenticated local fixture account.
// Real adapters must replace this entitlement lookup with their server-side store API.
const fixtureEntitlements = new Map([
    ['fixture-customer', new Set(['general', 'example-editor'])]
]);

async function submitFixture({ origin, token, code, product, authenticatedAccount, fetchImpl = fetch }) {
    if (!fixtureEntitlements.has(authenticatedAccount)) throw new Error('A signed-in fixture customer is required.');
    const owned = fixtureEntitlements.get(authenticatedAccount).has(product);
    return fetchImpl(new URL('/api/v1/store/results', origin), {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
        body: JSON.stringify({ code, product, status: owned ? 'verified' : 'not_confirmed' }),
        redirect: 'error',
        signal: AbortSignal.timeout(5000)
    });
}

module.exports = { submitFixture };
