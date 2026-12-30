import DefaultTheme from "vitepress/theme"
import type { Theme } from "vitepress"
import ResultEvidenceCell from "./ResultEvidenceCell.vue"
import DelegatedMatrix from "./DelegatedMatrix.vue"
import MatrixBody from "./MatrixBody"
import RunHistory from "./RunHistory.vue"
import TermRow from "./TermRow.vue"
import SupportBar from "./SupportBar.vue"
import MeasuredSoon from "./MeasuredSoon.vue"
import ResultList from "./ResultList.vue"
import CountPills from "./CountPills.vue"
import "./tooltip.css"
import "./result-cells.css"
import "./glossary-links.css"
import "./breadcrumb.css"
import "./hero.css"
import "./bar-rows.css"

export default {
  extends: DefaultTheme,
  enhanceApp({ app }) {
    // Existing links to a row in a matrix keep the terminal, filters and comparison.
    if (typeof window !== "undefined" && window.location.hash === "#feature-reset-method") {
      window.history.replaceState(window.history.state, "", "#feature-reset-ris")
    }
    app.component("ResultEvidenceCell", ResultEvidenceCell)
    app.component("DelegatedMatrix", DelegatedMatrix)
    app.component("MatrixBody", MatrixBody)
    app.component("RunHistory", RunHistory)
    // #37761: one component per pattern, for every page.
    app.component("TermRow", TermRow)
    app.component("SupportBar", SupportBar)
    app.component("MeasuredSoon", MeasuredSoon)
    app.component("ResultList", ResultList)
    app.component("CountPills", CountPills)
  },
} satisfies Theme
