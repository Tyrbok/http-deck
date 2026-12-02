export type ResultTab = 'response' | 'request' | 'tests-console'

export function createResultTabState(run: (index: number) => void) {
  let selected: ResultTab = 'response'
  return {
    get selected() {
      return selected
    },
    select(tab: ResultTab) {
      selected = tab
    },
    run(index: number) {
      run(index)
    }
  }
}
