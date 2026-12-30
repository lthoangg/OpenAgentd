/**
 * Downloaded speech models, kept on this device in IndexedDB: it holds files
 * this large in every WebView and browser the app runs in, over custom
 * schemes too. Files stay gzipped as downloaded and are unpacked on loading.
 */
import { LANGUAGES, VAD, type ModelFile } from './models'

const DATABASE = 'oa.voice'
const FILES = 'models'

interface StoredModel {
  sha256: string
  data: Blob
}

function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DATABASE, 1)
    request.onupgradeneeded = () => request.result.createObjectStore(FILES)
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error ?? new Error('Could not open the speech model storage'))
  })
}

async function transact<T>(mode: IDBTransactionMode, work: (files: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const database = await open()
  try {
    return await new Promise<T>((resolve, reject) => {
      const transaction = database.transaction(FILES, mode)
      const request = work(transaction.objectStore(FILES))
      // Settled on the transaction, not the request: a write is only kept once it completes.
      transaction.oncomplete = () => resolve(request.result)
      transaction.onabort = () => reject(transaction.error ?? new Error('Could not use the speech model storage'))
    })
  } finally {
    database.close()
  }
}

/** The names of the models kept here. One whose hash the app no longer lists is dropped. */
export async function storedModels(): Promise<string[]> {
  const wanted = new Map([VAD, ...LANGUAGES.map(({ model }) => model)].map((model) => [model.name, model.sha256]))
  const names = (await transact('readonly', (files) => files.getAllKeys())).map(String)
  const kept: string[] = []
  for (const name of names) {
    const stored = await transact<StoredModel | undefined>('readonly', (files) => files.get(name))
    if (stored && stored.sha256 === wanted.get(name)) kept.push(name)
    else await removeModel(name)
  }
  return kept
}

export async function storeModel(model: ModelFile, data: Blob): Promise<void> {
  const stored: StoredModel = { sha256: model.sha256, data }
  await transact('readwrite', (files) => files.put(stored, model.name))
}

export async function removeModel(name: string): Promise<void> {
  await transact('readwrite', (files) => files.delete(name))
}

/** A kept model, unpacked; null when this device no longer has it (the system may clear storage). */
export async function readModel(model: ModelFile): Promise<ArrayBuffer | null> {
  const stored = await transact<StoredModel | undefined>('readonly', (files) => files.get(model.name))
  return stored && stored.sha256 === model.sha256 ? gunzip(stored.data) : null
}

export function gunzip(data: Blob): Promise<ArrayBuffer> {
  return new Response(data.stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer()
}
