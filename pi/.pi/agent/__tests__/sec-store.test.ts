/**
 * /sec store. Spec: sec-lib/model/Sec.tla, Store = "global" (SecModule.cfg
 * shows that a module Map loses the secrets on /reload).
 *
 * - The store lives on globalThis, so a new module instance sees it.
 * - entries() is a copy: a call snapshot does not change later.
 * - process.env never gets a value.
 */
import { describe, it, expect, beforeEach } from "vitest";
import { getStore } from "../sec-lib/store.ts";

const VALUE = "s3cr3t-Value_42";

beforeEach(() => getStore().clear());

describe("store", () => {
	it("keeps a value and lists names in order", () => {
		const s = getStore();
		s.set("B", "bbbbbbbb");
		s.set("A", VALUE);
		expect(s.get("A")).toBe(VALUE);
		expect(s.names()).toEqual(["A", "B"]);
	});

	it("removes a value", () => {
		const s = getStore();
		s.set("A", VALUE);
		expect(s.delete("A")).toBe(true);
		expect(s.delete("A")).toBe(false);
		expect(s.get("A")).toBeUndefined();
	});

	it("gives a copy that later changes do not touch", () => {
		const s = getStore();
		s.set("A", VALUE);
		const snap = s.entries();
		s.delete("A");
		expect(snap).toEqual([{ name: "A", value: VALUE }]);
	});

	it("is the same store after the module loads again (/reload)", async () => {
		getStore().set("A", VALUE);
		// @ts-expect-error vite query import: a new module instance, tsc does not know it
		const again = await import("../sec-lib/store.ts?reload=1");
		expect(again.getStore().get("A")).toBe(VALUE);
	});

	it("does not put the value in process.env", () => {
		getStore().set("A", VALUE);
		expect(Object.values(process.env)).not.toContain(VALUE);
	});
});
