import assert from 'node:assert';

export let totalPassed = 0;
export let totalFailed = 0;
export const failureDetails = [];

let suitePrefix = '';
let beforeEachHooks = [];
let afterEachHooks = [];

export const queue = [];

export function describe(name, fn) {
  const prev = suitePrefix;
  suitePrefix = prev ? `${prev} > ${name}` : name;
  fn();
  suitePrefix = prev;
}

export function it(name, fn) {
  const fullName = `${suitePrefix} > ${name}`;
  const beHooks = [...beforeEachHooks];
  const aeHooks = [...afterEachHooks];
  queue.push({ name: fullName, fn, beHooks, aeHooks });
}

export function beforeEach(fn) {
  beforeEachHooks.push(fn);
}

export function afterEach(fn) {
  afterEachHooks.push(fn);
}

export function expect(actual) {
  return {
    toBe(expected) {
      assert.strictEqual(actual, expected, `Expected ${JSON.stringify(actual)} to be ${JSON.stringify(expected)}`);
    },
    toEqual(expected) {
      assert.deepStrictEqual(actual, expected, `Expected deep equality`);
    },
    toContain(expected) {
      if (typeof actual === 'string' || Array.isArray(actual)) {
        assert.ok(actual.includes(expected), `Expected ${JSON.stringify(actual)} to contain ${JSON.stringify(expected)}`);
      } else {
        throw new Error(`toContain unsupported type`);
      }
    },
    toBeTruthy() {
      assert.ok(actual, `Expected truthy, got ${actual}`);
    },
    toBeFalsy() {
      assert.ok(!actual, `Expected falsy, got ${actual}`);
    },
    toBeDefined() {
      assert.notStrictEqual(actual, undefined, `Expected value to be defined`);
    },
    toBeUndefined() {
      assert.strictEqual(actual, undefined, `Expected value to be undefined`);
    },
    toHaveProperty(prop, value) {
      assert.ok(actual && typeof actual === 'object' && prop in actual, `Expected object to have property ${prop}`);
      if (arguments.length > 1) {
        assert.deepStrictEqual(actual[prop], value, `Expected property ${prop} to equal ${JSON.stringify(value)}`);
      }
    },
    toHaveBeenCalled() {
      assert.ok(actual?.mock?.calls?.length > 0, `Expected function to have been called`);
    },
    toHaveBeenCalledWith(...args) {
      const calls = actual?.mock?.calls || [];
      assert.ok(calls.length > 0, `Expected function to have been called`);
      assert.deepStrictEqual(calls[calls.length - 1], args, `Expected last call arguments to match`);
    },
    toThrow() {
      if (typeof actual !== 'function') throw new Error(`Expected a function to check for throw`);
      let threw = false;
      try { actual(); } catch (e) { threw = true; }
      assert.ok(threw, `Expected function to throw`);
    },
    not: {
      toBe(expected) {
        assert.notStrictEqual(actual, expected, `Expected ${actual} NOT to be ${expected}`);
      },
      toEqual(expected) {
        assert.notDeepStrictEqual(actual, expected, `Expected not deepEqual`);
      },
      toContain(expected) {
        assert.ok(!actual.includes(expected), `Expected NOT to contain ${expected}`);
      },
      toThrow() {
        if (typeof actual !== 'function') throw new Error(`Expected a function to check for not.toThrow`);
        let threw = false;
        let err = null;
        try { actual(); } catch (e) { threw = true; err = e; }
        assert.ok(!threw, `Expected function NOT to throw, but it threw: ${err?.message}`);
      }
    }
  };
}

export const vi = {
  fn: (impl) => {
    const mock = (...args) => {
      mock.mock.calls.push(args);
      return impl ? impl(...args) : undefined;
    };
    mock.mock = { calls: [] };
    mock.mockImplementation = (fn) => { impl = fn; return mock; };
    mock.mockResolvedValue = (val) => { impl = async () => val; return mock; };
    mock.mockReturnValue = (val) => { impl = () => val; return mock; };
    return mock;
  },
  spyOn: (target, method) => {
    const orig = target[method];
    let override = null;
    const onceList = [];

    const spy = (...args) => {
      spy.mock.calls.push(args);
      if (onceList.length > 0) {
        const nextImpl = onceList.shift();
        return nextImpl(...args);
      }
      if (override) return override(...args);
      return orig ? orig.apply(target, args) : undefined;
    };

    if (method === 'getAuthVerificationSnapshot') {
      globalThis.__authVerificationSnapshotSpy = spy;
    }
    if (method === 'reloadAuthUser') {
      globalThis.__reloadAuthUserSpy = spy;
    }

    spy.mock = { calls: [] };
    spy.mockImplementation = (fn) => { override = fn; return spy; };
    spy.mockImplementationOnce = (fn) => { onceList.push(fn); return spy; };
    spy.mockResolvedValue = (val) => { override = async () => val; return spy; };
    spy.mockResolvedValueOnce = (val) => { onceList.push(async () => val); return spy; };
    spy.mockRejectedValue = (err) => { override = async () => { throw err; }; return spy; };
    spy.mockRejectedValueOnce = (err) => { onceList.push(async () => { throw err; }); return spy; };
    spy.mockReturnValue = (val) => { override = () => val; return spy; };
    spy.mockReturnValueOnce = (val) => { onceList.push(() => val); return spy; };
    spy.mockRestore = () => {
      target[method] = orig;
      if (method === 'getAuthVerificationSnapshot') globalThis.__authVerificationSnapshotSpy = null;
      if (method === 'reloadAuthUser') globalThis.__reloadAuthUserSpy = null;
    };

    target[method] = spy;
    return spy;
  },
  restoreAllMocks: () => {
    globalThis.__authVerificationSnapshotSpy = null;
    globalThis.__reloadAuthUserSpy = null;
  },
  clearAllMocks: () => {
    globalThis.__authVerificationSnapshotSpy = null;
    globalThis.__reloadAuthUserSpy = null;
  }
};
