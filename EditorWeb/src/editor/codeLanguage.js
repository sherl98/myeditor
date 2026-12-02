import { HighlightStyle, StreamLanguage, syntaxHighlighting } from '@codemirror/language'
import { tags } from '@lezer/highlight'

const javascript = () => import('@codemirror/legacy-modes/mode/javascript')
const markup = () => import('@codemirror/legacy-modes/mode/xml')
const clike = () => import('@codemirror/legacy-modes/mode/clike')
const languages = new Map()
function register(names, load, mode) {
  const language = async () => StreamLanguage.define((await load())[mode])
  for (const name of names.split(' ')) languages.set(name, language)
}
register('js javascript jsx', javascript, 'javascript')
register('ts typescript tsx', javascript, 'typescript')
register('json', javascript, 'json')
register('html', markup, 'html')
register('xml', markup, 'xml')
register('cpp c++', clike, 'cpp')
register('c', clike, 'c')
register('css', () => import('@codemirror/legacy-modes/mode/css'), 'css')
register('py python', () => import('@codemirror/legacy-modes/mode/python'), 'python')
register('sh bash zsh shell', () => import('@codemirror/legacy-modes/mode/shell'), 'shell')
register('swift', () => import('@codemirror/legacy-modes/mode/swift'), 'swift')
register('go', () => import('@codemirror/legacy-modes/mode/go'), 'go')
register('rust rs', () => import('@codemirror/legacy-modes/mode/rust'), 'rust')
register('yaml yml', () => import('@codemirror/legacy-modes/mode/yaml'), 'yaml')
register('sql', () => import('@codemirror/legacy-modes/mode/sql'), 'standardSQL')
const markdown = async () => (await import('@codemirror/lang-markdown')).markdownLanguage
languages.set('markdown', markdown)
languages.set('md', markdown)

const theme = syntaxHighlighting(
  HighlightStyle.define([
    { tag: [tags.keyword, tags.operatorKeyword, tags.heading], class: 'syntax-keyword' },
    { tag: [tags.string, tags.regexp, tags.attributeValue, tags.link], class: 'syntax-string' },
    { tag: [tags.number, tags.bool, tags.null, tags.atom], class: 'syntax-literal' },
    {
      tag: [tags.typeName, tags.tagName, tags.propertyName, tags.function(tags.variableName)],
      class: 'syntax-name',
    },
    { tag: tags.comment, class: 'syntax-comment' },
  ]),
)
const extensions = new Map()
export function codeLanguage(name) {
  const load = languages.get(name?.toLowerCase())
  if (!load) return null
  if (!extensions.has(load))
    extensions.set(
      load,
      load().then((language) => [language, theme]),
    )
  return extensions.get(load)
}
