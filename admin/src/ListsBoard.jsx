import { useEffect, useMemo, useState } from 'react'
import {
  DndContext,
  DragOverlay,
  PointerSensor,
  pointerWithin,
  rectIntersection,
  useDraggable,
  useDroppable,
  useSensor,
  useSensors,
} from '@dnd-kit/core'
import { SortableContext, arrayMove, useSortable, verticalListSortingStrategy } from '@dnd-kit/sortable'
import { CSS } from '@dnd-kit/utilities'
import { createList, deleteList, fetchLists, renameList, reorderLists, setListBooks } from './api'

// Book lists = the named sections on the mobile Books screen. The first
// column is every book (সব আইনের বই, always shown in the app); dragging a
// book from it into a list adds it there, and a book can be in many lists.
// Dragging between two lists moves it; dragging a list's book back onto the
// all-books column (or clicking ×) removes it from that list.
//
// Drag ids encode where an item lives, since the same book can appear in
// several columns at once:
//   all:<bookId>              a book in the all-books column
//   item:<listId>:<bookId>    a book inside a list
//   col:all | col:<listId>    a column's empty drop area
const ALL = 'all'

function parseId(id) {
  const [kind, a, b] = String(id).split(':')
  if (kind === 'all') return { column: ALL, bookId: Number(a) }
  if (kind === 'item') return { column: Number(a), bookId: Number(b) }
  if (kind === 'col') return { column: a === ALL ? ALL : Number(a), bookId: null }
  return null
}

// Prefer the column under the pointer; fall back to overlap so a drop just
// outside a column edge still lands somewhere sensible.
function collisionDetection(args) {
  const hits = pointerWithin(args)
  return hits.length > 0 ? hits : rectIntersection(args)
}

function BookLabel({ book }) {
  return (
    <span className="board-book-label">
      <span className="board-book-title">{book.title}</span>
      {book.author && <span className="board-book-author">{book.author}</span>}
    </span>
  )
}

function AllBookCard({ book, listCount }) {
  const { attributes, listeners, setNodeRef, isDragging } = useDraggable({ id: `all:${book.id}` })
  return (
    <li
      ref={setNodeRef}
      className={isDragging ? 'board-card dragging' : 'board-card'}
      {...attributes}
      {...listeners}
    >
      <BookLabel book={book} />
      {listCount > 0 && (
        <span className="board-badge" title={`In ${listCount} list(s)`}>
          {listCount}
        </span>
      )}
    </li>
  )
}

function ListBookCard({ listId, book, onRemove }) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: `item:${listId}:${book.id}`,
  })
  const style = { transform: CSS.Transform.toString(transform), transition }
  return (
    <li
      ref={setNodeRef}
      style={style}
      className={isDragging ? 'board-card dragging' : 'board-card'}
      {...attributes}
      {...listeners}
    >
      <BookLabel book={book} />
      <button
        type="button"
        className="board-remove"
        aria-label={`Remove ${book.title} from this list`}
        title="Remove from this list"
        // Stop the pointer-down from starting a drag on the card.
        onPointerDown={(e) => e.stopPropagation()}
        onClick={() => onRemove(book.id)}
      >
        ×
      </button>
    </li>
  )
}

function Column({ id, className, header, children }) {
  const { setNodeRef, isOver } = useDroppable({ id: `col:${id}` })
  return (
    <div className={`board-column ${className ?? ''} ${isOver ? 'over' : ''}`}>
      {header}
      <ul ref={setNodeRef} className="board-cards">
        {children}
      </ul>
    </div>
  )
}

export default function ListsBoard({ books }) {
  const [lists, setLists] = useState([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState(null)
  const [newName, setNewName] = useState('')
  const [filter, setFilter] = useState('')
  const [activeBookId, setActiveBookId] = useState(null)

  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 5 } }))

  const booksById = useMemo(() => new Map(books.map((b) => [b.id, b])), [books])

  // How many lists each book is in, for the badge in the all-books column.
  const listCounts = useMemo(() => {
    const counts = new Map()
    lists.forEach((l) => l.book_ids.forEach((id) => counts.set(id, (counts.get(id) ?? 0) + 1)))
    return counts
  }, [lists])

  const filteredBooks = useMemo(() => {
    const q = filter.trim().toLowerCase()
    if (!q) return books
    return books.filter(
      (b) => b.title.toLowerCase().includes(q) || (b.author ?? '').toLowerCase().includes(q),
    )
  }, [books, filter])

  async function loadLists() {
    setError(null)
    try {
      setLists(await fetchLists())
    } catch (err) {
      setError(err.message)
    } finally {
      setLoading(false)
    }
  }

  // Reload whenever the book list changes too: deleting a book removes it
  // from every list server-side.
  useEffect(() => {
    loadLists()
  }, [books])

  async function handleCreate(e) {
    e.preventDefault()
    const name = newName.trim()
    if (!name) return
    try {
      await createList(name)
      setNewName('')
      await loadLists()
    } catch (err) {
      alert(err.message)
    }
  }

  async function handleRename(list) {
    const name = prompt('List name', list.name)
    if (name == null || !name.trim() || name.trim() === list.name) return
    try {
      await renameList(list.id, name.trim())
      await loadLists()
    } catch (err) {
      alert(err.message)
    }
  }

  async function handleDelete(list) {
    if (!confirm(`Delete the list "${list.name}"? Its books are not deleted.`)) return
    try {
      await deleteList(list.id)
      await loadLists()
    } catch (err) {
      alert(err.message)
    }
  }

  async function handleMove(index, delta) {
    const target = index + delta
    if (target < 0 || target >= lists.length) return
    const previous = lists
    const reordered = arrayMove(lists, index, target)
    setLists(reordered)
    try {
      await reorderLists(reordered.map((l) => l.id))
    } catch (err) {
      setLists(previous)
      alert(err.message)
    }
  }

  // Optimistically applies `changes` ({ listId: newBookIds }) and saves each
  // changed list; on failure, reloads the server's view and reports it.
  async function applyChanges(changes) {
    const entries = Object.entries(changes)
    if (entries.length === 0) return
    setLists((current) =>
      current.map((l) => (changes[l.id] ? { ...l, book_ids: changes[l.id] } : l)),
    )
    try {
      await Promise.all(entries.map(([id, ids]) => setListBooks(Number(id), ids)))
    } catch (err) {
      alert(err.message)
      await loadLists()
    }
  }

  function removeFromList(listId, bookId) {
    const list = lists.find((l) => l.id === listId)
    if (!list) return
    applyChanges({ [listId]: list.book_ids.filter((id) => id !== bookId) })
  }

  function handleDragEnd({ active, over }) {
    setActiveBookId(null)
    if (!over) return
    const from = parseId(active.id)
    const to = parseId(over.id)
    if (!from || !to) return
    const { bookId } = from

    // Dropped on the all-books column: take it out of the list it came from.
    if (to.column === ALL) {
      if (from.column !== ALL) removeFromList(from.column, bookId)
      return
    }

    const target = lists.find((l) => l.id === to.column)
    if (!target) return
    const targetIds = target.book_ids

    // Reordering inside one list.
    if (from.column === to.column) {
      const oldIndex = targetIds.indexOf(bookId)
      const newIndex = to.bookId == null ? targetIds.length - 1 : targetIds.indexOf(to.bookId)
      if (oldIndex === -1 || newIndex === -1 || oldIndex === newIndex) return
      applyChanges({ [target.id]: arrayMove(targetIds, oldIndex, newIndex) })
      return
    }

    const changes = {}
    if (!targetIds.includes(bookId)) {
      const overIndex = to.bookId == null ? -1 : targetIds.indexOf(to.bookId)
      const insertAt = overIndex === -1 ? targetIds.length : overIndex
      changes[target.id] = [...targetIds.slice(0, insertAt), bookId, ...targetIds.slice(insertAt)]
    }
    // List-to-list drags move the book (copy it by dragging from all books).
    if (from.column !== ALL) {
      const source = lists.find((l) => l.id === from.column)
      if (source) changes[source.id] = source.book_ids.filter((id) => id !== bookId)
    }
    applyChanges(changes)
  }

  const activeBook = activeBookId == null ? null : booksById.get(activeBookId)

  return (
    <section className="panel">
      <h2>Book lists ({lists.length})</h2>
      <p className="hint">
        Each list is a section on the mobile Books screen, above সব আইনের বই (which always shows every
        book). Drag books from the first column into a list. Drag between lists to move a book, back to the
        first column or × to remove it. A book can be in several lists. Empty lists are hidden in the app.
      </p>

      <form className="board-new-list" onSubmit={handleCreate}>
        <input
          type="text"
          placeholder="New list name, e.g. দেওয়ানি আইন"
          value={newName}
          onChange={(e) => setNewName(e.target.value)}
        />
        <button type="submit" disabled={!newName.trim()}>
          Add list
        </button>
      </form>

      {loading && <p>Loading…</p>}
      {error && <p className="error">{error}</p>}

      {!loading && !error && (
        <DndContext
          sensors={sensors}
          collisionDetection={collisionDetection}
          onDragStart={({ active }) => setActiveBookId(parseId(active.id)?.bookId ?? null)}
          onDragCancel={() => setActiveBookId(null)}
          onDragEnd={handleDragEnd}
        >
          <div className="board">
            <Column
              id={ALL}
              className="board-column-all"
              header={
                <div className="board-column-header">
                  <div className="board-column-title">
                    <strong>সব আইনের বই</strong>
                    <span className="board-count">{books.length}</span>
                  </div>
                  <input
                    type="search"
                    className="board-filter"
                    placeholder="Filter books…"
                    value={filter}
                    onChange={(e) => setFilter(e.target.value)}
                  />
                </div>
              }
            >
              {filteredBooks.map((book) => (
                <AllBookCard key={book.id} book={book} listCount={listCounts.get(book.id) ?? 0} />
              ))}
            </Column>

            {lists.map((list, index) => {
              const listBooks = list.book_ids.map((id) => booksById.get(id)).filter(Boolean)
              return (
                <Column
                  key={list.id}
                  id={list.id}
                  header={
                    <div className="board-column-header">
                      <div className="board-column-title">
                        <strong>{list.name}</strong>
                        <span className="board-count">{listBooks.length}</span>
                      </div>
                      <div className="board-column-actions">
                        <button
                          type="button"
                          className="secondary"
                          title="Move list left (earlier in the app)"
                          disabled={index === 0}
                          onClick={() => handleMove(index, -1)}
                        >
                          ◀
                        </button>
                        <button
                          type="button"
                          className="secondary"
                          title="Move list right (later in the app)"
                          disabled={index === lists.length - 1}
                          onClick={() => handleMove(index, 1)}
                        >
                          ▶
                        </button>
                        <button type="button" className="secondary" onClick={() => handleRename(list)}>
                          Rename
                        </button>
                        <button type="button" className="danger" onClick={() => handleDelete(list)}>
                          Delete
                        </button>
                      </div>
                    </div>
                  }
                >
                  <SortableContext
                    items={listBooks.map((b) => `item:${list.id}:${b.id}`)}
                    strategy={verticalListSortingStrategy}
                  >
                    {listBooks.map((book) => (
                      <ListBookCard
                        key={book.id}
                        listId={list.id}
                        book={book}
                        onRemove={(bookId) => removeFromList(list.id, bookId)}
                      />
                    ))}
                  </SortableContext>
                  {listBooks.length === 0 && <li className="board-empty">Drop books here</li>}
                </Column>
              )
            })}

            {lists.length === 0 && (
              <div className="board-column board-placeholder">Add a list above, then drag books into it.</div>
            )}
          </div>

          <DragOverlay dropAnimation={null}>
            {activeBook && (
              <div className="board-card overlay">
                <BookLabel book={activeBook} />
              </div>
            )}
          </DragOverlay>
        </DndContext>
      )}
    </section>
  )
}
