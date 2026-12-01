/**
 * Open state of the structure page's plan band (the staged-DDL review
 * surface): the summon rail's plan button toggles it, the mounted page
 * shows and hides the band with it. Page-scoped — unmount resets.
 */
import { ref } from 'vue'

export const structurePlanPanelOpen = ref(false)
