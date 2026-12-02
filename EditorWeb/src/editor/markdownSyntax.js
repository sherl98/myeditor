import {
  Decoration,
  lineNumbers,
  highlightWhitespace,
  ViewPlugin,
  WidgetType,
} from '@codemirror/view'
import { markdownLanguage } from '@codemirror/lang-markdown'
import { Language, HighlightStyle, syntaxHighlighting } from '@codemirror/language'
import { tags, styleTags } from '@lezer/highlight'

class LineEnding extends WidgetType {
  eq() {
    return true
  }
  toDOM() {
    const marker = document.createElement('span')
    marker.className = 'source-line-ending'
    marker.textContent = '¬'
    marker.setAttribute('aria-hidden', 'true')
    return marker
  }
}
const lineEnding = new LineEnding()
function visibleLineEndings(view) {
  const marks = []
  const { doc } = view.state
  let line = doc.lineAt(view.viewport.from)
  while (line.to <= view.viewport.to) {
    if (line.to < doc.length)
      marks.push(Decoration.widget({ widget: lineEnding, side: 1 }).range(line.to))
    if (line.number === doc.lines) break
    line = doc.line(line.number + 1)
  }
  return Decoration.set(marks)
}
const lineEndings = ViewPlugin.fromClass(
  class {
    constructor(view) {
      this.decorations = visibleLineEndings(view)
    }
    update(update) {
      if (update.docChanged || update.viewportChanged)
        this.decorations = visibleLineEndings(update.view)
    }
  },
  { decorations: (plugin) => plugin.decorations },
)

export const markdownSourceExtensions = [
  lineEndings,
  lineNumbers(),
  highlightWhitespace(),
  new Language(
    markdownLanguage.data,
    markdownLanguage.parser.configure({
      props: [
        styleTags({
          HeaderMark: tags.heading,
          QuoteMark: tags.quote,
          ListMark: tags.list,
        }),
      ],
    }),
    [],
    'markdown',
  ),
  syntaxHighlighting(
    HighlightStyle.define([
      { tag: tags.heading, class: 'md-source-heading' },
      { tag: tags.strong, class: 'md-source-strong' },
      { tag: tags.emphasis, class: 'md-source-emphasis' },
      { tag: tags.strikethrough, class: 'md-source-strike' },
      { tag: [tags.quote, tags.link, tags.url], class: 'md-source-link' },
      { tag: tags.list, class: 'md-source-list' },
      { tag: tags.monospace, class: 'md-source-code' },
      { tag: [tags.processingInstruction, tags.meta], class: 'md-source-marker' },
    ]),
  ),
]
