import { defineAxiomaticLayout } from '@design-axioms/layout'
import './declaration.ts'
import { startInspection } from './inspection.ts'
import { startLiveUpdates } from './live-update.ts'
import { startOrientationMaps } from './orientation-map.ts'
import { startPageControls } from './page-controls.ts'
import { startSearch } from './search.ts'
import { startProseDiffs } from './prose-diff.ts'
import { startSourceExplorers } from './source-explorer.ts'
import { startCodeCalloutNavigation } from './code-callout-navigation.ts'
import { startCodeReflow } from './code-reflow.ts'

defineAxiomaticLayout()
startPageControls()
startLiveUpdates()
startSearch()
startInspection()
startOrientationMaps()
startProseDiffs()
startSourceExplorers()
startCodeCalloutNavigation()
startCodeReflow()
