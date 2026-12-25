// Copies of 3 private names of Roam, from its public builders. If Roam changes one, the skills are not served, the send
// is refused, or the outcome is "failed": each gives a notice.
import * as v1 from "@earendil-works/pi-roam/v1";
import { MachineId } from "@earendil-works/pi-roam/v1/environments";
import { defineMentionType } from "@earendil-works/pi-roam/v1/mentions";

const { bool, int, listOf, obj, oneOf, str } = v1;
const source = oneOf("user", "project");
const folder = str({ max: 4096, pattern: `^$|${v1.PLACED_PATH_PATTERN}` });
const Skill = obj({ position: int(), name: str(), description: str(), path: str(), source, disableModelInvocation: bool() });

export const NAMES = {
	/** plugins/prompt/skills-list.ts: also the skills that are not in the prompt. */
	SkillsList: v1.plugin("pi.prompt").remote("skills-list", {
		...{ version: 1, params: { workspace: v1.WorkspaceId, machine: MachineId, folder }, hostAddress: () => v1.Server() },
		admission: obj({ kind: v1.KindName, within: oneOf("machine", "place") }),
		state: {
			status: oneOf("reading", "failed", "found"),
			skills: listOf(Skill),
			skipped: listOf(obj({ position: int(), path: str(), source })),
		},
	}),
	/** plugins/files/file-mention.ts: a file or a folder. */
	FileMention: defineMentionType("pi.files.file", obj({ machine: str(), path: str() })),
	/** plugins/prompt/skill-mention.ts */
	SkillMention: defineMentionType("pi.prompt.skill", obj({ name: str() })),
};
