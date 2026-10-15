/**
 * X6 vue-shape teleport activation. Rendering this component once in the
 * app root mounts every card component INSIDE the main app tree (full
 * app context: pinia, i18n) instead of an isolated createApp per node —
 * the prerequisite for cards reading store-derived state directly.
 *
 * Module-level call: getTeleport() flips the global active flag once;
 * module caching keeps repeated imports (HMR) from calling it again.
 */
import { getTeleport } from '@antv/x6-vue-shape'

export const erTeleport = getTeleport()
