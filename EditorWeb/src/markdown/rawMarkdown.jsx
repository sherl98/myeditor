import React, { useSyncExternalStore } from 'react'
import { ReadingRaw } from './readingRaw.jsx'
import { sourceMatches, subscribeSourceMatches } from '../search/searchPresentation.js'
import { DecoratorNode, $getNodeByKey, $getState, $setState, createState } from 'lexical'
import { useCellValue } from '@mdxeditor/gurx'
import {
  realmPlugin,
  addImportVisitor$,
  addExportVisitor$,
  addLexicalNode$,
  addSyntaxExtension$,
  addMdastExtension$,
  addToMarkdownExtension$,
  readOnly$,
} from '@mdxeditor/editor'
import { toMarkdown } from 'mdast-util-to-markdown'
import { gfmToMarkdown } from 'mdast-util-gfm'
import { frontmatterToMarkdown } from 'mdast-util-frontmatter'
import { markdownOptions, needsRawParagraph, hasMixedTaskItems } from './markdown.js'
import { SourceEditor } from '../editor/SourceEditor.jsx'
import { blockCaptureExtension, blockImportVisitor } from '../editor/documentSync.js'

// YAML or TOML front matter: metadata, folded while reading.
const FRONT_MATTER = /^(---|\+\+\+)\n([\s\S]*?)\n\1$/

function RawBlock({ editor, nodeKey, value, inline }) {
  const readOnly = useCellValue(readOnly$)
  const searched = useSyncExternalStore(subscribeSourceMatches, () => sourceMatches.has(nodeKey))
  const frontMatter = !inline && FRONT_MATTER.exec(value)
  if (frontMatter && readOnly) {
    const fields = frontMatter[2].split('\n').filter((line) => /^[^\s#-][^:]*:/.test(line)).length
    return (
      <details className="front-matter">
        <summary>元数据{fields ? ` · ${fields} 项` : ''}</summary>
        <SourceEditor value={value} readOnly={true} nodeKey={nodeKey} label="文档元数据" />
      </details>
    )
  }
  const source = (
    <SourceEditor
      value={value}
      readOnly={readOnly}
      inline={inline}
      nodeKey={nodeKey}
      label="Markdown 原文块"
      onChange={(next) => {
        editor.update(() => {
          const node = $getNodeByKey(nodeKey)
          if (node instanceof RawMarkdownNode) node.setRaw(next)
        })
      }}
    />
  )
  return readOnly && !searched ? (
    <ReadingRaw value={value} inline={inline} source={source} />
  ) : (
    source
  )
}

class RawMarkdownNode extends DecoratorNode {
  constructor(raw = '', inline = false, key) {
    super(key)
    this.__raw = raw
    this.__inline = inline
  }
  static getType() {
    return 'raw-markdown'
  }
  static clone(node) {
    return new RawMarkdownNode(node.__raw, node.__inline, node.__key)
  }
  static importJSON(node) {
    return new RawMarkdownNode(node.raw, node.inline)
  }
  exportJSON() {
    return { type: 'raw-markdown', version: 1, raw: this.__raw, inline: this.__inline }
  }
  createDOM() {
    return document.createElement(this.__inline ? 'span' : 'div')
  }
  updateDOM() {
    return false
  }
  isInline() {
    return this.__inline
  }
  getTextContent() {
    return this.__raw
  }
  setRaw(value) {
    if (value !== this.__raw) this.getWritable().__raw = value
  }
  decorate(editor) {
    return (
      <RawBlock editor={editor} nodeKey={this.getKey()} value={this.__raw} inline={this.__inline} />
    )
  }
}

// Nested definitions travel with their quote or list item when it is edited.
// Lexical needs a DOM anchor; the declaration itself stays in node state.
const definitionSource = createState('source', {
  parse: (value) => (typeof value === 'string' ? value : ''),
})

class ReferenceDefinitionNode extends DecoratorNode {
  $config() {
    return this.config('reference-definition', {
      extends: DecoratorNode,
      stateConfigs: [definitionSource],
    })
  }
  createDOM() {
    return document.createElement('template')
  }
  updateDOM() {
    return false
  }
  isInline() {
    return false
  }
  isIsolated() {
    return true
  }
  isKeyboardSelectable() {
    return false
  }
}

// Raw Markdown inside a paragraph, heading or table cell flows with the text.
function isPhrasing(parent) {
  return (
    !!parent &&
    !['root', 'blockquote', 'list', 'listItem', 'footnoteDefinition'].includes(parent.type)
  )
}

function rawSource(node) {
  if (node.data?.originalMarkdown) return node.data.originalMarkdown
  if (node.type === 'html') return node.value
  if (node.type === 'yaml') return `---\n${node.value}\n---`
  if (node.type === 'toml') return `+++\n${node.value}\n+++`
  try {
    return toMarkdown(node, {
      extensions: [gfmToMarkdown(), frontmatterToMarkdown(['yaml', 'toml'])],
    }).trimEnd()
  } catch {
    return node.value || node.raw || ''
  }
}

export const rawMarkdownPlugin = realmPlugin({
  init(realm) {
    realm.pubIn({
      [addSyntaxExtension$]: markdownOptions.extensions,
      [addMdastExtension$]: [...markdownOptions.mdastExtensions, blockCaptureExtension],
      [addLexicalNode$]: [RawMarkdownNode, ReferenceDefinitionNode],
      [addImportVisitor$]: [
        blockImportVisitor,
        {
          testNode: 'definition',
          visitNode({ mdastNode, lexicalParent }) {
            lexicalParent.append(
              $setState(new ReferenceDefinitionNode(), definitionSource, rawSource(mdastNode)),
            )
          },
        },
        {
          priority: 100,
          testNode: (node) =>
            ['html', 'yaml', 'toml', 'rawInline', 'footnoteReference'].includes(node.type) ||
            needsRawParagraph(node) ||
            hasMixedTaskItems(node),
          visitNode({ mdastNode, mdastParent, lexicalParent }) {
            lexicalParent.append(new RawMarkdownNode(rawSource(mdastNode), isPhrasing(mdastParent)))
          },
        },
        {
          priority: -100,
          testNode: () => true,
          visitNode({ mdastNode, mdastParent, lexicalParent }) {
            const raw = rawSource(mdastNode)
            if (!raw) throw new Error('无法无损显示此 Markdown 结构')
            lexicalParent.append(new RawMarkdownNode(raw, isPhrasing(mdastParent)))
          },
        },
      ],
      [addExportVisitor$]: [
        {
          testLexicalNode: (node) => node instanceof RawMarkdownNode,
          visitLexicalNode({ lexicalNode, mdastParent, actions }) {
            actions.appendToParent(mdastParent, { type: 'rawMarkdown', value: lexicalNode.__raw })
          },
        },
        {
          testLexicalNode: (node) => node instanceof ReferenceDefinitionNode,
          visitLexicalNode({ lexicalNode, mdastParent, actions }) {
            actions.appendToParent(mdastParent, {
              type: 'rawMarkdown',
              value: $getState(lexicalNode, definitionSource),
            })
          },
        },
      ],
      [addToMarkdownExtension$]: { handlers: { rawMarkdown: (node) => node.value } },
    })
  },
})
