/**
 * The speech models voice input can download: TinyASR's, from its Hugging
 * Face repository at one revision, each held to the size and SHA-256 written
 * here. One file may serve several languages. Every one needs the speech
 * detector (``VAD``), which comes with the first download.
 *
 * To move to a new revision, take sizes and hashes from
 * ``https://huggingface.co/api/models/TelegramMessenger/TinyASR/tree/<revision>/models``;
 * a stored file whose hash is no longer listed is dropped (``model-store.ts``).
 */
const SOURCE = 'https://huggingface.co/TelegramMessenger/TinyASR/resolve/0b8ad96c026b90e3d47e20fa2b3d7b0c87a68239/models'

export interface ModelFile {
  /** The file's name there, and the id it is kept under here. */
  name: string
  /** Bytes to download (gzip). */
  bytes: number
  /** SHA-256 of the download. */
  sha256: string
}

export interface VoiceLanguage {
  /** The engine's code. */
  code: string
  name: string
  /** What the listening button shows: the code without its script or dialect. */
  tag: string
  model: ModelFile
}

const file = (name: string, bytes: number, sha256: string): ModelFile => ({ name, bytes, sha256 })

export const VAD = file('silero_vad.onnx.gz', 1936861, '4f4fd094f7d05a852d037c5c190c91fd2c0b87047f4f788da63ad7322e7fbc13')

const MODELS = {
  'en-ru-uk': file('en-ru-uk.tzf.gz', 33400935, '5215d4e6c90b9c119f1267862d83833ba5b6ea9c28c5df4ebefe4265e26f2f53'),
  'vi': file('vi.tzf.gz', 36794068, '57435cb0ccc03aabd571b15fe550dcb5474f7abc75d4e7f541aaa7d5cf6d25fe'),
  'nl-sv-no-da-is-af': file('nl-sv-no-da-is-af.tzf.gz', 38278216, 'f3953e13b986071c11fc333ae6d9ca973fc0a67e9364fb5203e4ac7082e8d234'),
  'ro-sq': file('ro-sq.tzf.gz', 36809390, '3ded1e7a2330cf38ebabbf1521d90f91ab6f3c32fbf01be009910fc190546d91'),
  'am': file('am.tzf.gz', 36730123, '51a75b6df8bdc1b1d220015c5a9849499dfe63b8e1c59b7e9d4fa5777f6bb827'),
  'ar': file('ar.tzf.gz', 31288180, 'ab77dcb6a17fd2b4b0d0ecf1534f6b1147ab28dbabcd6e5a4c4340bdd5eeb4e3'),
  'ka-hy': file('ka-hy.tzf.gz', 36813389, '28977ea8f4dae34968e1bc8f717dc8c34773fdbad97e5991c4fa369e22e5d73b'),
  'gu-bn-pa-si-or-as': file('gu-bn-pa-si-or-as.tzf.gz', 38290793, '5199fb8981ed019731d7baa1b078043607814b9c10ee76f0ef741a4583d9c83d'),
  'tr-az': file('tr-az.tzf.gz', 31313496, '8c24de3262e4615cb0734a32be7ebf9e48eaddf60d9a9bfd4f95d16bb0691a78'),
  'tt-ba': file('tt-ba.tzf.gz', 37754681, '3417ec872ce7cd9fff0935534a01d788d05b66d5c3e1b6c84f2b46d020442052'),
  'be': file('be.tzf.gz', 36771925, '550c75a2e67f7d9a8f9a294a30d174ea3d4e6823035ce7905581f034c406f744'),
  'bn': file('bn.tzf.gz', 35834382, 'acf676cdf33b97072f83224a5af7af105f1a4d86d7e448b6a4afc5d387cba791'),
  'bg-sr-hr-bs-sl-mk': file('bg-sr-hr-bs-sl-mk.tzf.gz', 36792910, '5a0818f88129b4ca15a6e5684901329a056661d9b8b8025d69ac8bb242d9d189'),
  'my': file('my.tzf.gz', 35838550, 'd0deec7b8c745e5f66424c3b98e745d300b0c5f881372a040216dfcbdffda7ce'),
  'yue': file('yue.tzf.gz', 39728127, '8e7cce5aed5c546930259bb7f0eb5073b72194c2a403775b5b30e00c32fec29e'),
  'zh': file('zh.tzf.gz', 37248428, '533cd1ccf30fc6f4e0308dfa81f80f0323bacc51a927c1850a24e7a8e176bb59'),
  'pl-cs-sk': file('pl-cs-sk.tzf.gz', 31813763, '66ecf9a7b787e9dc77e8b1eb56357e38f309101ea8c531825b34961f8da891fd'),
  'hu-fi-et': file('hu-fi-et.tzf.gz', 37774766, '1a9748a89206e1dd0d34111d36e9c26e6ce81118da9258287601adcaaebca353'),
  'fr-de': file('fr-de.tzf.gz', 32274593, 'bad824503ae2250abab9004e36e863746e540209e01200a2294314e185a6b226'),
  'el': file('el.tzf.gz', 35845004, 'd3f8672c1908d2bcc34c92ee33b32ea89deea0c0e94559b923d5b4a7f3cc2361'),
  'he': file('he.tzf.gz', 37799563, 'dcda824d137c690816796803af6dfccaab82beb3a1d9387e446803b12aa2d365'),
  'hi-mr-ur': file('hi-mr-ur.tzf.gz', 31845582, 'e3e961db0dfb0fc7508b70015280a1e7aae97d5a458840ca08b7d475e59a94ed'),
  'id-ms': file('id-ms.tzf.gz', 31307736, '5f4dc3a9a59b4ffbac3dfcef3cbd487c1859cb3967f38c1400e7a85230ae7eac'),
  'en-es-it-pt': file('en-es-it-pt.tzf.gz', 32201841, '7f2dcfcf16abd076769291aff538afa48ae08697c1ec69b90c7b9896f28b2e20'),
  'ja': file('ja.tzf.gz', 38764152, 'a45ae9ceefd835f445129186d305162ee40a2c7603b2c8bd762e4a51cbb303d7'),
  'ta-te-kn-ml': file('ta-te-kn-ml.tzf.gz', 38749394, '650a602c38c3472f0edc7aed79419fa059dc1b8887dc2e49e2333503add04853'),
  'kk-ky': file('kk-ky.tzf.gz', 37766858, '9af0bc3bb49824d7c5e02a9f81118b19d5d8984af75479a8ab18e8e0ccc7bd12'),
  'en-km': file('en-km.tzf.gz', 30127841, '3c967ecf85208ef859f8610084df306b844f01a82f072aeda1413f960774d590'),
  'ko': file('ko.tzf.gz', 37771646, '90628502ceb88b0d06f7d47a0d01f2a2c5be7ff5df940050c8a58837396a24f0'),
  'ku': file('ku.tzf.gz', 36787158, '142e1985f19571e75761fecd7d40d27d67f6c21090e4245cdebbb28205b08ae8'),
  'th-lo': file('th-lo.tzf.gz', 36804870, '0293cfe94a3a344c308365e348570427d6436f7bcc737da961d69eedc4c2b7d8'),
  'lt-lv': file('lt-lv.tzf.gz', 36807639, '908d833e27a77289c20ff114b9567e45836d33eb7b79af037df649906b7d6991'),
  'mn': file('mn.tzf.gz', 36715471, '4ad0c074a4996f2e7de27a96504b5967fb53dc218b1c701c7c7b34d87f50f295'),
  'fa': file('fa.tzf.gz', 35815690, '88dce8f9af55e337f325834222808017fe5764a35e5a8ac52375b4779808e71f'),
  'tg': file('tg.tzf.gz', 36742394, '362f72d70df36b7c7dfeb78b440165d2c3035468dcb39eed0997aa371ebe2f69'),
  'tk': file('tk.tzf.gz', 36778359, '17c8a03f92f6a80f3d20536fea81b685b8fe801f7b2226c767cf0f27fb27c967'),
  'uz': file('uz.tzf.gz', 34192838, '28593eb4d94907077162a508c3953913e25ee1ae7e1c49888812e86e4a955546'),
} as const satisfies Record<string, ModelFile>

const NAMES: readonly (readonly [code: string, name: string, model: keyof typeof MODELS])[] = [
  // First, as the two this project tests; the rest are the publisher's word.
  ['en', 'English', 'en-ru-uk'],
  ['vi', 'Vietnamese', 'vi'],
  // By name.
  ['af', 'Afrikaans', 'nl-sv-no-da-is-af'],
  ['sq', 'Albanian', 'ro-sq'],
  ['am', 'Amharic', 'am'],
  ['ar', 'Arabic', 'ar'],
  ['hy', 'Armenian', 'ka-hy'],
  ['as', 'Assamese', 'gu-bn-pa-si-or-as'],
  ['az', 'Azerbaijani', 'tr-az'],
  ['ba', 'Bashkir', 'tt-ba'],
  ['be', 'Belarusian', 'be'],
  ['bn', 'Bengali', 'bn'],
  ['bs', 'Bosnian', 'bg-sr-hr-bs-sl-mk'],
  ['bg', 'Bulgarian', 'bg-sr-hr-bs-sl-mk'],
  ['my', 'Burmese', 'my'],
  ['yue', 'Cantonese', 'yue'],
  ['zh-Hans', 'Chinese (Simplified)', 'zh'],
  ['zh-Hant', 'Chinese (Traditional)', 'zh'],
  ['hr', 'Croatian', 'bg-sr-hr-bs-sl-mk'],
  ['cs', 'Czech', 'pl-cs-sk'],
  ['da', 'Danish', 'nl-sv-no-da-is-af'],
  ['nl', 'Dutch', 'nl-sv-no-da-is-af'],
  ['et', 'Estonian', 'hu-fi-et'],
  ['fi', 'Finnish', 'hu-fi-et'],
  ['fr', 'French', 'fr-de'],
  ['ka', 'Georgian', 'ka-hy'],
  ['de', 'German', 'fr-de'],
  ['el', 'Greek', 'el'],
  ['gu', 'Gujarati', 'gu-bn-pa-si-or-as'],
  ['he', 'Hebrew', 'he'],
  ['hi', 'Hindi', 'hi-mr-ur'],
  ['hu', 'Hungarian', 'hu-fi-et'],
  ['is', 'Icelandic', 'nl-sv-no-da-is-af'],
  ['id', 'Indonesian', 'id-ms'],
  ['it', 'Italian', 'en-es-it-pt'],
  ['ja', 'Japanese', 'ja'],
  ['kn', 'Kannada', 'ta-te-kn-ml'],
  ['kk', 'Kazakh', 'kk-ky'],
  ['km', 'Khmer', 'en-km'],
  ['ko', 'Korean', 'ko'],
  ['ku-Kurmanji', 'Kurdish (Kurmanji)', 'ku'],
  ['ku-Sorani', 'Kurdish (Sorani)', 'ku'],
  ['ky', 'Kyrgyz', 'kk-ky'],
  ['lo', 'Lao', 'th-lo'],
  ['lv', 'Latvian', 'lt-lv'],
  ['lt', 'Lithuanian', 'lt-lv'],
  ['mk', 'Macedonian', 'bg-sr-hr-bs-sl-mk'],
  ['ms', 'Malay', 'id-ms'],
  ['ml', 'Malayalam', 'ta-te-kn-ml'],
  ['mr', 'Marathi', 'hi-mr-ur'],
  ['mn', 'Mongolian', 'mn'],
  ['no-Bokmål', 'Norwegian (Bokmål)', 'nl-sv-no-da-is-af'],
  ['no-Nynorsk', 'Norwegian (Nynorsk)', 'nl-sv-no-da-is-af'],
  ['or', 'Odia', 'gu-bn-pa-si-or-as'],
  ['fa', 'Persian', 'fa'],
  ['pl', 'Polish', 'pl-cs-sk'],
  ['pt', 'Portuguese', 'en-es-it-pt'],
  ['pa', 'Punjabi', 'gu-bn-pa-si-or-as'],
  ['ro', 'Romanian', 'ro-sq'],
  ['ru', 'Russian', 'en-ru-uk'],
  ['sr', 'Serbian (Cyrillic)', 'bg-sr-hr-bs-sl-mk'],
  ['sr_latn', 'Serbian (Latin)', 'bg-sr-hr-bs-sl-mk'],
  ['si', 'Sinhala', 'gu-bn-pa-si-or-as'],
  ['sk', 'Slovak', 'pl-cs-sk'],
  ['sl', 'Slovenian', 'bg-sr-hr-bs-sl-mk'],
  ['es', 'Spanish', 'en-es-it-pt'],
  ['sv', 'Swedish', 'nl-sv-no-da-is-af'],
  ['tg', 'Tajik', 'tg'],
  ['ta', 'Tamil', 'ta-te-kn-ml'],
  ['tt', 'Tatar', 'tt-ba'],
  ['te', 'Telugu', 'ta-te-kn-ml'],
  ['th', 'Thai', 'th-lo'],
  ['tr', 'Turkish', 'tr-az'],
  ['tk', 'Turkmen', 'tk'],
  ['uk', 'Ukrainian', 'en-ru-uk'],
  ['ur', 'Urdu', 'hi-mr-ur'],
  ['uz-Latn', 'Uzbek (Latin)', 'uz'],
  ['uz-Cyrl', 'Uzbek (Cyrillic)', 'uz'],
]

export const LANGUAGES: readonly VoiceLanguage[] = NAMES.map(([code, name, model]) => ({
  code,
  name,
  tag: (code.split(/[-_]/)[0] ?? code).toUpperCase(),
  model: MODELS[model],
}))

export function voiceLanguage(code: string | null): VoiceLanguage | undefined {
  return LANGUAGES.find((language) => language.code === code)
}

export function modelUrl(model: ModelFile): string {
  return `${SOURCE}/${model.name}`
}
