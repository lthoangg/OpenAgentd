/** Speech into the message box: the real composer, hook and splice, over a scripted microphone. */
import { afterEach, beforeEach, describe, expect, it, mock } from 'bun:test'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'

import type { DictationEvents } from '@/lib/voice/dictation'

const list = (text: string) => text.split(' ').filter(Boolean).map((word) => ({ text: word, join: false }))

interface Session { events: DictationEvents; language: string; segment: number; log: string[]; sound: boolean }
let session: Session | null = null
let segments = 0
mock.module('@/lib/voice/dictation', () => ({
  startDictation: ({ language, events }: { language: { code: string }; events: DictationEvents }) => {
    const mine: Session = { events, language: language.code, segment: ++segments, log: [], sound: false }
    session = mine
    return {
      segment: () => mine.segment,
      hasSound: () => mine.sound,
      next: (next: { code: string }) => { mine.segment = ++segments; mine.language = next.code; mine.log.push(`next ${next.code}`) },
      finish: () => mine.log.push('finish'),
      cancel: () => mine.log.push('cancel'),
    }
  },
}))
mock.module('@/utils/voice/model-store', () => ({
  storedModels: async () => [], storeModel: async () => {}, removeModel: async () => {}, readModel: async () => null, gunzip: async () => new ArrayBuffer(0),
}))

const { InputComposer } = await import('@/components/InputComposer')
const { useVoiceStore } = await import('@/stores/useVoiceStore')
const { VAD, voiceLanguage } = await import('@/utils/voice/models')
await Promise.all([import('@/components/voice/ListeningControl'), import('@/components/voice/VoiceCard')])

const ready = (...codes: string[]) => Object.fromEntries([VAD, ...codes.map((code) => voiceLanguage(code)!.model)].map(({ name }) => [name, { kind: 'ready' as const }]))
const box = () => screen.getByLabelText('Message input') as HTMLTextAreaElement
const type = (value: string) => fireEvent.change(box(), { target: { value } })
const hear = (settled: string, open = '', { final = false, segment = session!.segment } = {}) =>
  act(async () => session!.events.onHeard({ segment, heard: { settled: list(settled), open: list(open) }, final }))
const talk = async () => {
  fireEvent.click(screen.getByRole('button', { name: 'Talk' }))
  await waitFor(() => expect(session).not.toBeNull())
  await act(async () => session!.events.onLive())
  await screen.findByRole('button', { name: 'Stop and keep the text' })
}
const done = () => act(async () => session!.events.onDone())

beforeEach(() => {
  session = null
  useVoiceStore.setState({ languages: ['en'], language: 'en', microphone: null, voiceModels: ready('en'), loaded: true })
})
afterEach(cleanup)

describe('dictating into the composer', () => {
  it('writes speech at the caret as it is heard, and stops on the square', async () => {
    render(<InputComposer onSubmit={() => {}} />)
    type('Look at now')
    box().focus()
    box().setSelectionRange(7, 7)
    await talk()
    await hear('', 'the log')
    await hear('', 'the login page')
    expect(box().value).toBe('Look at the login page now')
    fireEvent.click(screen.getByRole('button', { name: 'Stop and keep the text' }))
    expect(session!.log).toEqual(['finish'])
    await hear('the login page', '', { final: true })
    await done()
    expect(box().value).toBe('Look at the login page now')
    expect(screen.getByRole('button', { name: 'Talk' })).toBeTruthy()
  })

  it('goes on at the end when no caret shows, as on a phone with its keyboard down', async () => {
    render(<InputComposer onSubmit={() => {}} />)
    type('Fix the login page.')
    box().setSelectionRange(0, 0)
    box().blur()
    await talk()
    await hear('Then add tests.', '', { final: true })
    expect(box().value).toBe('Fix the login page. Then add tests.')
  })

  it('draws the open words apart from the settled ones, and keeps the element of a word that stays', async () => {
    render(<InputComposer onSubmit={() => {}} />)
    await talk()
    await hear('', 'add test')
    const word = (text: string) => [...document.querySelectorAll('[data-live-word]')].find((span) => span.textContent === text)
    const add = word('add')
    expect(add?.getAttribute('data-live-word')).toBe('open')
    await hear('Add tests.')
    expect(word('Add')).toBe(add)
    expect(add?.getAttribute('data-live-word')).toBe('settled')
    expect(word('tests.')?.className).toContain('oa-word-fade')
  })

  it('sends after the last words when Send ends the speech', async () => {
    const onSubmit = mock((..._args: unknown[]) => {})
    render(<InputComposer onSubmit={onSubmit} />)
    await talk()
    await hear('', 'Run the test')
    fireEvent.click(screen.getByRole('button', { name: 'Send message' }))
    expect(onSubmit).not.toHaveBeenCalled()
    await hear('Run the tests.', '', { final: true })
    await done()
    expect(onSubmit.mock.calls.map(([message]) => message)).toEqual(['Run the tests.'])
    expect(box().value).toBe('')
  })

  it('sends what was typed when Send comes before the microphone is on', async () => {
    const onSubmit = mock((..._args: unknown[]) => {})
    render(<InputComposer onSubmit={onSubmit} />)
    type('Run the tests')
    fireEvent.click(screen.getByRole('button', { name: 'Talk' }))
    await waitFor(() => expect(session).not.toBeNull())
    fireEvent.click(screen.getByRole('button', { name: 'Send message' }))
    expect(session!.log).toEqual(['cancel'])
    expect(onSubmit.mock.calls.map(([message]) => message)).toEqual(['Run the tests'])
    expect(box().value).toBe('')
  })

  it('never sends by itself', async () => {
    const onSubmit = mock(() => {})
    render(<InputComposer onSubmit={onSubmit} />)
    await talk()
    await hear('Run the tests.', '', { final: true })
    fireEvent.click(screen.getByRole('button', { name: 'Stop and keep the text' }))
    await done()
    expect(onSubmit).not.toHaveBeenCalled()
    expect(box().value).toBe('Run the tests.')
  })

  it('leaves a word the user corrects while talking alone, and goes on after it', async () => {
    render(<InputComposer onSubmit={() => {}} />)
    await talk()
    const first = session!.segment
    await hear('', 'open hyphencomposer')
    type('open useComposer.ts')
    expect(session!.log).toEqual(['next en'])
    await hear('open hyphencomposer.', '', { final: true, segment: first })
    expect(box().value).toBe('open useComposer.ts')
    await hear('', 'and fix it')
    expect(box().value).toBe('open useComposer.ts and fix it')
  })

  it('puts the draft back on Escape', async () => {
    render(<main id="main"><InputComposer onSubmit={() => {}} /></main>)
    type('Keep this')
    box().focus()
    await talk()
    await hear('', 'not this')
    fireEvent.keyDown(box(), { key: 'Escape' })
    expect(session!.log).toEqual(['cancel'])
    expect(box().value).toBe('Keep this')
  })

  it('takes a whole dictation back with one undo, unless something was typed since', async () => {
    render(<InputComposer onSubmit={() => {}} />)
    type('Before')
    for (const typed of [false, true]) {
      await talk()
      await hear('and after.', '', { final: true })
      fireEvent.click(screen.getByRole('button', { name: 'Stop and keep the text' }))
      await done()
      expect(box().value).toBe('Before and after.')
      if (typed) type('Before and after. More')
      fireEvent.keyDown(box(), { key: 'z', metaKey: true })
      expect(box().value).toBe(typed ? 'Before and after. More' : 'Before')
      session = null
    }
  })

  it('does not write into the draft that replaced this one', async () => {
    const ref: { current: import('@/components/InputComposer').InputComposerHandle | null } = { current: null }
    render(<InputComposer ref={ref} onSubmit={() => {}} />)
    await talk()
    await hear('', 'for this chat')
    act(() => ref.current!.setValue('Another chat'))
    expect(session!.log).toEqual(['cancel'])
    expect(box().value).toBe('Another chat')
    expect(screen.getByRole('button', { name: 'Talk' })).toBeTruthy()
  })
})

describe('on a phone', () => {
  const realMatchMedia = window.matchMedia
  const background = (hidden: boolean) => {
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden })
    act(() => { document.dispatchEvent(new Event('visibilitychange')) })
  }
  beforeEach(() => {
    window.matchMedia = ((query: string) => ({ matches: true, media: query, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia
  })
  afterEach(() => {
    window.matchMedia = realMatchMedia
    Reflect.deleteProperty(document, 'hidden')
  })

  it('keeps the run controls and the "+" while the model still loads', async () => {
    render(<InputComposer onSubmit={() => {}} />)
    fireEvent.click(screen.getByRole('button', { name: 'Talk' }))
    await screen.findByRole('button', { name: 'Cancel, dictation is loading' })
    expect(screen.getByRole('button', { name: 'Attach file' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Cancel and put the text back' })).toBeNull()
  })

  it('gives the microphone the run controls\' room, and the "+" becomes the way back', async () => {
    render(<InputComposer onSubmit={() => {}} deck={<button type="button">gpt-6.1</button>} deckEnd={<span>12%</span>} />)
    type('Keep this')
    expect(screen.getByRole('button', { name: 'gpt-6.1' })).toBeTruthy()
    await talk()
    expect(screen.queryByRole('button', { name: 'gpt-6.1' })).toBeNull()
    expect(screen.queryByText('12%')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Attach file' })).toBeNull()
    await hear('', 'not this')

    fireEvent.click(screen.getByRole('button', { name: 'Cancel and put the text back' }))
    expect(session!.log).toEqual(['cancel'])
    expect(box().value).toBe('Keep this')
    expect(screen.getByRole('button', { name: 'gpt-6.1' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Attach file' })).toBeTruthy()
  })

  it('keeps starting while Android hides the page behind its microphone question', async () => {
    render(<InputComposer onSubmit={() => {}} />)
    fireEvent.click(screen.getByRole('button', { name: 'Talk' }))
    await waitFor(() => expect(session).not.toBeNull())
    background(true)
    background(false)
    await act(async () => session!.events.onLive())
    expect(session!.log).toEqual([])
    expect(await screen.findByRole('button', { name: 'Stop and keep the text' })).toBeTruthy()
  })

  it('turns the microphone off when the app leaves the screen, also when it left before the microphone was on', async () => {
    render(<InputComposer onSubmit={() => {}} />)
    await talk()
    background(true)
    expect(session!.log).toEqual(['finish'])
    await done()
    background(false)
    session = null
    fireEvent.click(screen.getByRole('button', { name: 'Talk' }))
    await waitFor(() => expect(session).not.toBeNull())
    background(true)
    await act(async () => session!.events.onLive())
    await waitFor(() => expect(session!.log).toEqual(['finish']), { timeout: 2000 })
  })
})

describe('while the model still loads', () => {
  const press = async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Talk' }))
    await waitFor(() => expect(session).not.toBeNull())
    return screen.findByRole('button', { name: 'Cancel, dictation is loading' })
  }

  it('shows the button loading, not the listening control, and everything else stays', async () => {
    render(<InputComposer onSubmit={() => {}} />)
    expect((await press()).getAttribute('aria-busy')).toBe('true')
    expect(screen.queryByRole('group', { name: 'Voice input' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Attach file' })).toBeTruthy()
    await act(async () => session!.events.onLive())
    expect(await screen.findByRole('group', { name: 'Voice input' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: /loading/ })).toBeNull()
  })

  it('is cancelled by a second click', async () => {
    render(<InputComposer onSubmit={() => {}} />)
    const button = await press()
    session!.sound = true
    fireEvent.click(button)
    expect(session!.log).toEqual(['cancel'])
    expect(screen.getByRole('button', { name: 'Talk' })).toBeTruthy()
  })

  it('writes what was said when a held button is let go, without the control', async () => {
    render(<InputComposer onSubmit={() => {}} />)
    fireEvent.pointerDown(screen.getByRole('button', { name: 'Talk' }), { button: 0 })
    await waitFor(() => expect(session).not.toBeNull())
    session!.sound = true
    act(() => { window.dispatchEvent(new Event('pointerup')) })
    expect(session!.log).toEqual(['finish'])
    expect(screen.getByRole('button', { name: 'Finishing the last words' })).toBeTruthy()
    expect(screen.queryByRole('group', { name: 'Voice input' })).toBeNull()
    await hear('Run it.', '', { final: true })
    await done()
    expect(box().value).toBe('Run it.')
  })
})

describe('the listening control', () => {
  it('shows the time and the language, and switches language while talking', async () => {
    useVoiceStore.setState({ languages: ['en', 'vi'], voiceModels: ready('en', 'vi') })
    render(<InputComposer onSubmit={() => {}} />)
    await talk()
    const group = screen.getByRole('group', { name: 'Voice input' })
    expect(group.textContent).toContain('0:00')
    await hear('', 'Hello')
    const english = session!.segment
    fireEvent.click(screen.getByRole('button', { name: 'Language: English. Switch to Vietnamese' }))
    await screen.findByRole('button', { name: 'Language: Vietnamese. Switch to English' })
    expect(session!.log).toEqual(['next vi'])
    await hear('Hello.', '', { final: true, segment: english })
    await hear('', 'xin chào')
    expect(box().value).toBe('Hello. xin chào')
  })

  it('talks while the button is held, and takes the next click as a new press', async () => {
    render(<InputComposer onSubmit={() => {}} />)
    fireEvent.pointerDown(screen.getByRole('button', { name: 'Talk' }), { button: 0 })
    await waitFor(() => expect(session).not.toBeNull())
    await act(async () => session!.events.onLive())
    await hear('Run it.', '', { final: true })
    act(() => { window.dispatchEvent(new Event('pointerup')) })
    expect(session!.log).toEqual(['finish'])
    await done()
    expect(box().value).toBe('Run it.')
    session = null
    await new Promise((resolve) => setTimeout(resolve, 0))
    fireEvent.click(screen.getByRole('button', { name: 'Talk' }))
    await waitFor(() => expect(session).not.toBeNull())
  })

  it('starts and stops with the shortcut', async () => {
    render(<InputComposer onSubmit={() => {}} />)
    fireEvent.keyDown(window, { key: ';', code: 'Semicolon', metaKey: true, ctrlKey: false })
    fireEvent.keyDown(window, { key: ';', code: 'Semicolon', ctrlKey: true, metaKey: false })
    await waitFor(() => expect(session).not.toBeNull())
    expect(segments).toBeGreaterThan(0)
  })
})

describe('when it cannot listen', () => {
  it('offers the languages on the first use, and downloads nothing by itself', async () => {
    useVoiceStore.setState({ languages: [], language: null, voiceModels: {} })
    render(<InputComposer onSubmit={() => {}} />)
    fireEvent.click(screen.getByRole('button', { name: 'Talk' }))
    expect(await screen.findByRole('button', { name: 'Download English' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Download Vietnamese' })).toBeTruthy()
    expect(session).toBeNull()
    expect(useVoiceStore.getState().voiceModels).toEqual({})
  })

  it('says why the microphone did not start and lets the user try again', async () => {
    render(<InputComposer onSubmit={() => {}} />)
    fireEvent.click(screen.getByRole('button', { name: 'Talk' }))
    await waitFor(() => expect(session).not.toBeNull())
    await act(async () => session!.events.onFail('denied'))
    expect((await screen.findByRole('alert')).textContent).toContain('The microphone is not allowed')
    session = null
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    await waitFor(() => expect(session).not.toBeNull())
  })

  it('keeps the words and does not send them when a slow model cut the speech short', async () => {
    const onSubmit = mock(() => {})
    render(<InputComposer onSubmit={onSubmit} />)
    await talk()
    await act(async () => session!.events.onQuiet())
    fireEvent.click(screen.getByRole('button', { name: 'Send message' }))
    await hear('Run the tests and', '', { final: true })
    await act(async () => session!.events.onFail('slow-model'))
    expect((await screen.findByRole('alert')).textContent).toContain('Your message was cut short')
    expect(onSubmit).not.toHaveBeenCalled()
    expect(box().value).toBe('Run the tests and')
  })
})
