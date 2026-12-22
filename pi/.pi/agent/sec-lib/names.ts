// /sec names: an upper-case shell word. The bash env variable is SEC_<NAME>.

const NAME = /^[A-Z][A-Z0-9_]{0,63}$/;

export const isValidName = (name: string): boolean => NAME.test(name);

export const envName = (name: string): string => `SEC_${name}`;

/** The names whose SEC_<NAME> shows as a whole word in the command. */
export function referencedNames(command: string, names: Iterable<string>): string[] {
	const out: string[] = [];
	for (const n of names) {
		const word = new RegExp(`(?<![A-Za-z0-9_])${envName(n)}(?![A-Za-z0-9_])`);
		if (word.test(command)) out.push(n);
	}
	return out;
}
