/**
 * Open state of the structure page's plan bar (the staged-DDL review
 * surface): the toolbar's plan button toggles it, the mounted page
 * shows and hides the bar with it. Page-scoped — unmount resets.
 */
import { ref } from 'vue'

export const structurePlanPanelOpen = ref(false)
