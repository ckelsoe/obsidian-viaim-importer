import type { ServiceProfile } from 'obsidian-recording-importer-core';

// viaim's web app has no per-recording address, so every note links to the
// workspace that lists them.
const VIAIM_WORKSPACE_URL = 'https://web.viaim.ai/cloud/workspace';

/**
 * Stored names for viaim notes. Every frontmatter key, marker and tag derives
 * from `keyPrefix`, so these must never change once notes exist.
 */
export const VIAIM_PROFILE: ServiceProfile = {
	keyPrefix: 'viaim',
	pluginId: 'viaim-importer',
	// viaim record ids are 32 hex digits; case is the only spelling difference.
	canonicalId: (id) => id.toLowerCase(),
	serviceName: 'viaim',
	pluginName: 'viaim Importer',
	recordingUrl: () => VIAIM_WORKSPACE_URL,
	placeholderCallout: [
		'> [!warning] Not imported: viaim has no transcript or summary',
		'> viaim has no transcript or summary for this recording yet. It may still be',
		'> processing. Open it in viaim to check, then re-run the import; this',
		'> placeholder is replaced automatically.',
		'>',
	],
	markDataType: 'viaim-mark',
	// viaim has no id-less legacy notes: a note without `viaim-id` is the user's.
	protectUnownedNotes: true,
	// viaim's summaries open with real section headings.
	keepLeadingSummaryHeading: true,
};
