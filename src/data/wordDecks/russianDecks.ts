/**
 * 俄语分级词库（ТРКИ / CEFR A1、A2）—— 接入既有 Word Lab 五步闭环。
 *
 * 设计约束：
 * - 词条字段忠实保留用户契约：id / word（带重音）/ meaning / pos / gender /
 *   exampleRu / exampleCn / level；同时映射成既有 WordEntry，五步状态机一行不改。
 * - word 字段存【非重音】形式以保证 findWord 小写命中；带重音写法放 wordAccented。
 * - 例句为原创教学句，不复制任何教材字节；配图走 emoji/SVG 兜底，零外链。
 * - DeckId 为 ru_a1 / ru_a2，不进 DECK_IDS（仍 7 个），仿 china_track 并列注册。
 */

import type { DeckId, DeckMeta, RussianCases, WordEntry } from '../../wordLabTypes'

export type RussianDeckId = 'ru_a1' | 'ru_a2'

/** 用户契约里的俄语词条原始结构（静态 JSON 等价物） */
export interface RussianWordSeed {
  id: string
  /** 带重音的西里尔词（展示用） */
  word: string
  /** 中文释义 */
  meaning: string
  /** 词性（中文标注） */
  pos: string
  /** 俄语特有：阳性 / 阴性 / 中性 */
  gender: '阳性' | '阴性' | '中性'
  exampleRu: string
  exampleCn: string
  /** ТРКИ / CEFR 分级 */
  level: 'A1' | 'A2'
  /** [S2 语法卡] 名词六格变格；动词/形容词省略（无性数格变化） */
  cases?: RussianCases
}

export const RUSSIAN_DECK_IDS: RussianDeckId[] = ['ru_a1', 'ru_a2']

export const RUSSIAN_DECK_META: Record<RussianDeckId, DeckMeta> = {
  ru_a1: {
    id: 'ru_a1' as DeckId,
    name: '俄语 A1',
    subtitle: 'ТРКИ A1 · 最基础的日常词',
    cefr: 'A1',
    shardSize: 300,
    emblem: '🇷🇺',
    tint: 'brand',
    language: 'ru',
  },
  ru_a2: {
    id: 'ru_a2' as DeckId,
    name: '俄语 A2',
    subtitle: 'ТРКИ A2 · 生活与出行高频词',
    cefr: 'A2',
    shardSize: 300,
    emblem: '🇷🇺',
    tint: 'mint',
    language: 'ru',
  },
}

/** 俄语 A1 种子：12 个最基础名词/动词/形容词，带重音与性数标注 */
const RU_A1_SEEDS: RussianWordSeed[] = [
  { id: 'ru-a1-01', word: 'во́да', meaning: '水', pos: '名词', gender: '阴性',
    exampleRu: 'Я пью во́ду.', exampleCn: '我在喝水。', level: 'A1',
    cases: { nom: 'во́да', gen: 'воды́', dat: 'воде́', acc: 'во́ду', ins: 'водо́й', pre: 'воде́' } },
  { id: 'ru-a1-02', word: 'хлеб', meaning: '面包', pos: '名词', gender: '阳性',
    exampleRu: 'Это све́жий хлеб.', exampleCn: '这是新鲜的面包。', level: 'A1',
    cases: { nom: 'хлеб', gen: 'хле́ба', dat: 'хле́бу', acc: 'хлеб', ins: 'хле́бом', pre: 'хле́бе' } },
  { id: 'ru-a1-03', word: 'ма́ма', meaning: '妈妈', pos: '名词', gender: '阴性',
    exampleRu: 'Моя́ ма́ма дома.', exampleCn: '我妈妈在家。', level: 'A1',
    cases: { nom: 'ма́ма', gen: 'ма́мы', dat: 'ма́ме', acc: 'ма́му', ins: 'ма́мой', pre: 'ма́ме' } },
  { id: 'ru-a1-04', word: 'друг', meaning: '朋友', pos: '名词', gender: '阳性',
    exampleRu: 'Он мой друг.', exampleCn: '他是我的朋友。', level: 'A1',
    cases: { nom: 'друг', gen: 'дру́га', dat: 'дру́гу', acc: 'дру́га', ins: 'дру́гом', pre: 'дру́ге' } },
  { id: 'ru-a1-05', word: 'ко́мната', meaning: '房间', pos: '名词', gender: '阴性',
    exampleRu: 'Эта ко́мната больша́я.', exampleCn: '这个房间很大。', level: 'A1',
    cases: { nom: 'ко́мната', gen: 'ко́мнаты', dat: 'ко́мнате', acc: 'ко́мнату', ins: 'ко́мнатой', pre: 'ко́мнате' } },
  { id: 'ru-a1-06', word: 'окно́', meaning: '窗户', pos: '名词', gender: '中性',
    exampleRu: 'Окно́ откры́то.', exampleCn: '窗户开着。', level: 'A1',
    cases: { nom: 'окно́', gen: 'окна́', dat: 'окну́', acc: 'окно́', ins: 'окно́м', pre: 'окне́' } },
  { id: 'ru-a1-07', word: 'чита́ть', meaning: '读', pos: '动词', gender: '中性',
    exampleRu: 'Я люблю́ чита́ть.', exampleCn: '我喜欢阅读。', level: 'A1' },
  { id: 'ru-a1-08', word: 'писа́ть', meaning: '写', pos: '动词', gender: '中性',
    exampleRu: 'Он пи́шет письмо́.', exampleCn: '他在写信。', level: 'A1' },
  { id: 'ru-a1-09', word: 'есть', meaning: '吃', pos: '动词', gender: '中性',
    exampleRu: 'Мы едим за́втрак.', exampleCn: '我们吃早餐。', level: 'A1' },
  { id: 'ru-a1-10', word: 'идти́', meaning: '走，去', pos: '动词', gender: '中性',
    exampleRu: 'Я иду́ в шко́лу.', exampleCn: '我去上学。', level: 'A1' },
  { id: 'ru-a1-11', word: 'хоро́ший', meaning: '好的', pos: '形容词', gender: '阳性',
    exampleRu: 'Это хоро́ший день.', exampleCn: '这是美好的一天。', level: 'A1' },
  { id: 'ru-a1-12', word: 'большо́й', meaning: '大的', pos: '形容词', gender: '阳性',
    exampleRu: 'Большо́й го́род.', exampleCn: '大城市。', level: 'A1' },
]

/** 俄语 A2 种子：12 个生活/出行高频词 */
const RU_A2_SEEDS: RussianWordSeed[] = [
  { id: 'ru-a2-01', word: 'вокза́л', meaning: '火车站', pos: '名词', gender: '阳性',
    exampleRu: 'По́езд при́был на вокза́л.', exampleCn: '火车到站了。', level: 'A2',
    cases: { nom: 'вокза́л', gen: 'вокза́ла', dat: 'вокза́лу', acc: 'вокза́л', ins: 'вокза́лом', pre: 'вокза́ле' } },
  { id: 'ru-a2-02', word: 'биле́т', meaning: '票', pos: '名词', gender: '阳性',
    exampleRu: 'Я купи́л биле́т.', exampleCn: '我买了票。', level: 'A2',
    cases: { nom: 'биле́т', gen: 'биле́та', dat: 'биле́ту', acc: 'биле́т', ins: 'биле́том', pre: 'биле́те' } },
  { id: 'ru-a2-03', word: 'гости́ница', meaning: '酒店', pos: '名词', gender: '阴性',
    exampleRu: 'Гости́ница недалеко́.', exampleCn: '酒店不远。', level: 'A2',
    cases: { nom: 'гости́ница', gen: 'гости́ницы', dat: 'гости́нице', acc: 'гости́ницу', ins: 'гости́ницей', pre: 'гости́нице' } },
  { id: 'ru-a2-04', word: 'у́лица', meaning: '街道', pos: '名词', gender: '阴性',
    exampleRu: 'Эта у́лица ста́рая.', exampleCn: '这条街很古老。', level: 'A2',
    cases: { nom: 'у́лица', gen: 'у́лицы', dat: 'у́лице', acc: 'у́лицу', ins: 'у́лицей', pre: 'у́лице' } },
  { id: 'ru-a2-05', word: 'магази́н', meaning: '商店', pos: '名词', gender: '阳性',
    exampleRu: 'Магази́н откры́т до ве́чера.', exampleCn: '商店开到晚上。', level: 'A2',
    cases: { nom: 'магази́н', gen: 'магази́на', dat: 'магази́ну', acc: 'магази́н', ins: 'магази́ном', pre: 'магази́не' } },
  { id: 'ru-a2-06', word: 'вре́мя', meaning: '时间', pos: '名词', gender: '中性',
    exampleRu: 'Ско́лько сейча́с вре́мени?', exampleCn: '现在几点了？', level: 'A2',
    cases: { nom: 'вре́мя', gen: 'вре́мени', dat: 'вре́мени', acc: 'вре́мя', ins: 'вре́менем', pre: 'вре́мени' } },
  { id: 'ru-a2-07', word: 'купи́ть', meaning: '买（完成体）', pos: '动词', gender: '中性',
    exampleRu: 'Я хочу́ купи́ть хлеб.', exampleCn: '我想买面包。', level: 'A2' },
  { id: 'ru-a2-08', word: 'говори́ть', meaning: '说，讲', pos: '动词', gender: '中性',
    exampleRu: 'Вы говори́те по-ру́сски?', exampleCn: '您说俄语吗？', level: 'A2' },
  { id: 'ru-a2-09', word: 'понима́ть', meaning: '理解', pos: '动词', gender: '中性',
    exampleRu: 'Я понима́ю вопрос.', exampleCn: '我理解这个问题。', level: 'A2' },
  { id: 'ru-a2-10', word: 'интере́сный', meaning: '有趣的', pos: '形容词', gender: '阳性',
    exampleRu: 'Э́то интере́сная кни́га.', exampleCn: '这是一本有趣的书。', level: 'A2' },
  { id: 'ru-a2-11', word: 'за́втрак', meaning: '早餐', pos: '名词', gender: '阳性',
    exampleRu: 'За́втрак уже́ гото́в.', exampleCn: '早餐已经准备好了。', level: 'A2',
    cases: { nom: 'за́втрак', gen: 'за́втрака', dat: 'за́втраку', acc: 'за́втрак', ins: 'за́втраком', pre: 'за́втраке' } },
  { id: 'ru-a2-12', word: 'рабо́та', meaning: '工作', pos: '名词', gender: '阴性',
    exampleRu: 'Моя́ рабо́та интере́сная.', exampleCn: '我的工作很有意思。', level: 'A2',
    cases: { nom: 'рабо́та', gen: 'рабо́ты', dat: 'рабо́те', acc: 'рабо́ту', ins: 'рабо́той', pre: 'рабо́те' } },
]

/**
 * [词库扩充] A2 增量 50 词：原创释义（≤20 字）与教学例句，不抄商业词书；
 * 名词一律带真实六格，重音统一用组合重音 U+0301，动词/形容词不写空 cases。
 */
const RU_A2_EXTRA: RussianWordSeed[] = [
  { id: 'ru-a2-13', word: 'аэропо́рт', meaning: '机场', pos: '名词', gender: '阳性', exampleRu: 'Аэропо́рт да́льше го́рода.', exampleCn: '机场离城较远。', level: 'A2', cases: { nom: 'аэропо́рт', gen: 'аэропо́рта', dat: 'аэропо́рту', acc: 'аэропо́рт', ins: 'аэропо́ртом', pre: 'аэропо́рте' } },
  { id: 'ru-a2-14', word: 'самолёт', meaning: '飞机', pos: '名词', gender: '阳性', exampleRu: 'Самолёт приземли́лся.', exampleCn: '飞机降落了。', level: 'A2', cases: { nom: 'самолёт', gen: 'самолёта', dat: 'самолёту', acc: 'самолёт', ins: 'самолётом', pre: 'самолёте' } },
  { id: 'ru-a2-15', word: 'по́езд', meaning: '火车', pos: '名词', gender: '阳性', exampleRu: 'По́езд ухо́дит в семь.', exampleCn: '火车七点出发。', level: 'A2', cases: { nom: 'по́езд', gen: 'по́езда', dat: 'по́езду', acc: 'по́езд', ins: 'по́ездом', pre: 'по́езде' } },
  { id: 'ru-a2-16', word: 'авто́бус', meaning: '公交车', pos: '名词', gender: '阳性', exampleRu: 'Авто́бус подошёл.', exampleCn: '公交车来了。', level: 'A2', cases: { nom: 'авто́бус', gen: 'авто́буса', dat: 'авто́бусу', acc: 'авто́бус', ins: 'авто́бусом', pre: 'авто́бусе' } },
  { id: 'ru-a2-17', word: 'метро́', meaning: '地铁', pos: '名词', gender: '中性', exampleRu: 'Я е́ду на метро́.', exampleCn: '我坐地铁。', level: 'A2', cases: { nom: 'метро́', gen: 'метро́', dat: 'метро́', acc: 'метро́', ins: 'метро́', pre: 'метро́' } },
  { id: 'ru-a2-18', word: 'такси́', meaning: '出租车', pos: '名词', gender: '中性', exampleRu: 'Мы взя́ли такси́.', exampleCn: '我们打了车。', level: 'A2', cases: { nom: 'такси́', gen: 'такси́', dat: 'такси́', acc: 'такси́', ins: 'такси́', pre: 'такси́' } },
  { id: 'ru-a2-19', word: 'пло́щадь', meaning: '广场；面积', pos: '名词', gender: '阴性', exampleRu: 'На пло́щади мити́нг.', exampleCn: '广场上有集会。', level: 'A2', cases: { nom: 'пло́щадь', gen: 'пло́щади', dat: 'пло́щади', acc: 'пло́щадь', ins: 'пло́щадью', pre: 'пло́щади' } },
  { id: 'ru-a2-20', word: 'музе́й', meaning: '博物馆', pos: '名词', gender: '阳性', exampleRu: 'Музе́й откры́т до ве́чера.', exampleCn: '博物馆开到晚上。', level: 'A2', cases: { nom: 'музе́й', gen: 'музе́я', dat: 'музе́ю', acc: 'музе́й', ins: 'музе́ем', pre: 'музе́е' } },
  { id: 'ru-a2-21', word: 'теа́тр', meaning: '剧院', pos: '名词', gender: '阳性', exampleRu: 'Мы были в теа́тре.', exampleCn: '我们去过剧院。', level: 'A2', cases: { nom: 'теа́тр', gen: 'теа́тра', dat: 'теа́тру', acc: 'теа́тр', ins: 'теа́тром', pre: 'теа́тре' } },
  { id: 'ru-a2-22', word: 'рестора́н', meaning: '餐厅', pos: '名词', gender: '阳性', exampleRu: 'Рестора́н по́лон.', exampleCn: '餐厅满了。', level: 'A2', cases: { nom: 'рестора́н', gen: 'рестора́на', dat: 'рестора́ну', acc: 'рестора́н', ins: 'рестора́ном', pre: 'рестора́не' } },
  { id: 'ru-a2-23', word: 'кафе́', meaning: '咖啡馆', pos: '名词', gender: '中性', exampleRu: 'Кафе́ на у́гле.', exampleCn: '咖啡馆在拐角。', level: 'A2', cases: { nom: 'кафе́', gen: 'кафе́', dat: 'кафе́', acc: 'кафе́', ins: 'кафе́', pre: 'кафе́' } },
  { id: 'ru-a2-24', word: 'ры́нок', meaning: '市场', pos: '名词', gender: '阳性', exampleRu: 'Ры́нок рабо́тает у́тром.', exampleCn: '市场早上营业。', level: 'A2', cases: { nom: 'ры́нок', gen: 'ры́нка', dat: 'ры́нку', acc: 'ры́нок', ins: 'ры́нком', pre: 'ры́нке' } },
  { id: 'ru-a2-25', word: 'апте́ка', meaning: '药店', pos: '名词', gender: '阴性', exampleRu: 'Апте́ка закры́та.', exampleCn: '药店关门了。', level: 'A2', cases: { nom: 'апте́ка', gen: 'апте́ки', dat: 'апте́ке', acc: 'апте́ку', ins: 'апте́кой', pre: 'апте́ке' } },
  { id: 'ru-a2-26', word: 'больни́ца', meaning: '医院', pos: '名词', gender: '阴性', exampleRu: 'Больни́ца неда́вно откры́лась.', exampleCn: '医院新开了。', level: 'A2', cases: { nom: 'больни́ца', gen: 'больни́цы', dat: 'больни́це', acc: 'больни́цу', ins: 'больни́цей', pre: 'больни́це' } },
  { id: 'ru-a2-27', word: 'врач', meaning: '医生', pos: '名词', gender: '阳性', exampleRu: 'Врач осмо́трел меня́.', exampleCn: '医生给我做了检查。', level: 'A2', cases: { nom: 'врач', gen: 'врача́', dat: 'врачу́', acc: 'врача́', ins: 'врачо́м', pre: 'враче́' } },
  { id: 'ru-a2-28', word: 'де́ньги', meaning: '钱', pos: '名词', gender: '阴性', exampleRu: 'У меня́ ма́ло де́нег.', exampleCn: '我的钱不多。', level: 'A2', cases: { nom: 'де́ньги', gen: 'де́нег', dat: 'де́ньгам', acc: 'де́ньги', ins: 'де́ньгами', pre: 'де́ньгах' } },
  { id: 'ru-a2-29', word: 'ка́рта', meaning: '地图；卡', pos: '名词', gender: '阴性', exampleRu: 'Я взя́л ка́рту го́рода.', exampleCn: '我拿了城市地图。', level: 'A2', cases: { nom: 'ка́рта', gen: 'ка́рты', dat: 'ка́рте', acc: 'ка́рту', ins: 'ка́ртой', pre: 'ка́рте' } },
  { id: 'ru-a2-30', word: 'чемода́н', meaning: '行李箱', pos: '名词', gender: '阳性', exampleRu: 'Чемода́н тяжёлый.', exampleCn: '行李箱很重。', level: 'A2', cases: { nom: 'чемода́н', gen: 'чемода́на', dat: 'чемода́ну', acc: 'чемода́н', ins: 'чемода́ном', pre: 'чемода́не' } },
  { id: 'ru-a2-31', word: 'ключ', meaning: '钥匙', pos: '名词', gender: '阳性', exampleRu: 'Я потеря́л ключ.', exampleCn: '我把钥匙丢了。', level: 'A2', cases: { nom: 'ключ', gen: 'ключа́', dat: 'ключу́', acc: 'ключ', ins: 'ключо́м', pre: 'ключе́' } },
  { id: 'ru-a2-32', word: 'телефо́н', meaning: '电话；手机', pos: '名词', gender: '阳性', exampleRu: 'Телефо́н звони́т.', exampleCn: '电话在响。', level: 'A2', cases: { nom: 'телефо́н', gen: 'телефо́на', dat: 'телефо́ну', acc: 'телефо́н', ins: 'телефо́ном', pre: 'телефо́не' } },
  { id: 'ru-a2-33', word: 'компью́тер', meaning: '电脑', pos: '名词', gender: '阳性', exampleRu: 'Компью́тер рабо́тает.', exampleCn: '电脑在运行。', level: 'A2', cases: { nom: 'компью́тер', gen: 'компью́тера', dat: 'компью́теру', acc: 'компью́тер', ins: 'компью́тером', pre: 'компью́тере' } },
  { id: 'ru-a2-34', word: 'интерне́т', meaning: '互联网', pos: '名词', gender: '阳性', exampleRu: 'Интерне́т бы́стрый.', exampleCn: '网络很快。', level: 'A2', cases: { nom: 'интерне́т', gen: 'интерне́та', dat: 'интерне́ту', acc: 'интерне́т', ins: 'интерне́том', pre: 'интерне́те' } },
  { id: 'ru-a2-35', word: 'газе́та', meaning: '报纸', pos: '名词', gender: '阴性', exampleRu: 'Я чита́ю газе́ту.', exampleCn: '我在看报纸。', level: 'A2', cases: { nom: 'газе́та', gen: 'газе́ты', dat: 'газе́те', acc: 'газе́ту', ins: 'газе́той', pre: 'газе́те' } },
  { id: 'ru-a2-36', word: 'журна́л', meaning: '杂志', pos: '名词', gender: '阳性', exampleRu: 'Журна́л на столе́.', exampleCn: '杂志在桌上。', level: 'A2', cases: { nom: 'журна́л', gen: 'журна́ла', dat: 'журна́лу', acc: 'журна́л', ins: 'журна́лом', pre: 'журна́ле' } },
  { id: 'ru-a2-37', word: 'фильм', meaning: '电影', pos: '名词', gender: '阳性', exampleRu: 'Фильм интере́сный.', exampleCn: '电影有意思。', level: 'A2', cases: { nom: 'фильм', gen: 'фи́льма', dat: 'фи́льму', acc: 'фильм', ins: 'фи́льмом', pre: 'фи́льме' } },
  { id: 'ru-a2-38', word: 'му́зыка', meaning: '音乐', pos: '名词', gender: '阴性', exampleRu: 'Му́зыка игра́ет.', exampleCn: '音乐在播放。', level: 'A2', cases: { nom: 'му́зыка', gen: 'му́зыки', dat: 'му́зыке', acc: 'му́зыку', ins: 'му́зыкой', pre: 'му́зыке' } },
  { id: 'ru-a2-39', word: 'пра́здник', meaning: '节日', pos: '名词', gender: '阳性', exampleRu: 'Пра́здник ско́ро.', exampleCn: '节日快到了。', level: 'A2', cases: { nom: 'пра́здник', gen: 'пра́здника', dat: 'пра́зднику', acc: 'пра́здник', ins: 'пра́здником', pre: 'пра́зднике' } },
  { id: 'ru-a2-40', word: 'пода́рок', meaning: '礼物', pos: '名词', gender: '阳性', exampleRu: 'Я купи́л пода́рок.', exampleCn: '我买了礼物。', level: 'A2', cases: { nom: 'пода́рок', gen: 'пода́рка', dat: 'пода́рку', acc: 'пода́рок', ins: 'пода́рком', pre: 'пода́рке' } },
  { id: 'ru-a2-41', word: 'со́сед', meaning: '邻居', pos: '名词', gender: '阳性', exampleRu: 'Со́сед помог мне.', exampleCn: '邻居帮了我。', level: 'A2', cases: { nom: 'со́сед', gen: 'со́седа', dat: 'со́седу', acc: 'со́седа', ins: 'со́седом', pre: 'со́седе' } },
  { id: 'ru-a2-42', word: 'колле́га', meaning: '同事', pos: '名词', gender: '阳性', exampleRu: 'Колле́га пришли́.', exampleCn: '同事们来了。', level: 'A2', cases: { nom: 'колле́га', gen: 'колле́ги', dat: 'колле́ге', acc: 'колле́гу', ins: 'колле́гой', pre: 'колле́ге' } },
  { id: 'ru-a2-43', word: 'е́хать', meaning: '乘车去', pos: '动词', gender: '中性', exampleRu: 'Я е́ду на рабо́ту.', exampleCn: '我乘车去上班。', level: 'A2' },
  { id: 'ru-a2-44', word: 'лете́ть', meaning: '飞；乘飞机', pos: '动词', gender: '中性', exampleRu: 'Мы летим в Москву́.', exampleCn: '我们飞往莫斯科。', level: 'A2' },
  { id: 'ru-a2-45', word: 'остана́вливаться', meaning: '停下；住店', pos: '动词', gender: '中性', exampleRu: 'Мы останови́лись в гости́нице.', exampleCn: '我们住在酒店。', level: 'A2' },
  { id: 'ru-a2-46', word: 'переходи́ть', meaning: '穿过；过街', pos: '动词', gender: '中性', exampleRu: 'Переходи́ у́лицу осторо́жно.', exampleCn: '小心过马路。', level: 'A2' },
  { id: 'ru-a2-47', word: 'покупа́ть', meaning: '买（经常）', pos: '动词', gender: '中性', exampleRu: 'Я покупа́ю проду́кты.', exampleCn: '我常买食品。', level: 'A2' },
  { id: 'ru-a2-48', word: 'иска́ть', meaning: '寻找', pos: '动词', gender: '中性', exampleRu: 'Я ищу́ ключи́.', exampleCn: '我在找钥匙。', level: 'A2' },
  { id: 'ru-a2-49', word: 'найти́', meaning: '找到', pos: '动词', gender: '中性', exampleRu: 'Я нашёл ключи́.', exampleCn: '我找到了钥匙。', level: 'A2' },
  { id: 'ru-a2-50', word: 'забы́ть', meaning: '忘记', pos: '动词', gender: '中性', exampleRu: 'Я забы́л зо́нтик.', exampleCn: '我忘了伞。', level: 'A2' },
  { id: 'ru-a2-51', word: 'по́мнить', meaning: '记得', pos: '动词', gender: '中性', exampleRu: 'Я по́мню э́тот день.', exampleCn: '我记得那一天。', level: 'A2' },
  { id: 'ru-a2-52', word: 'реша́ть', meaning: '解决；决定', pos: '动词', gender: '中性', exampleRu: 'Ну́жно реши́ть зада́чу.', exampleCn: '需要解决这道题。', level: 'A2' },
  { id: 'ru-a2-53', word: 'объясня́ть', meaning: '解释', pos: '动词', gender: '中性', exampleRu: 'Он объясня́ет пра́вило.', exampleCn: '他在讲规则。', level: 'A2' },
  { id: 'ru-a2-54', word: 'удо́бный', meaning: '方便的；舒适的', pos: '形容词', gender: '阳性', exampleRu: 'Удо́бное кресло.', exampleCn: '舒适的椅子。', level: 'A2' },
  { id: 'ru-a2-55', word: 'дорого́й', meaning: '贵的；亲爱的', pos: '形容词', gender: '阳性', exampleRu: 'Это дорого́й биле́т.', exampleCn: '这张票很贵。', level: 'A2' },
  { id: 'ru-a2-56', word: 'дешёвый', meaning: '便宜的', pos: '形容词', gender: '阳性', exampleRu: 'Дешёвый сувени́р.', exampleCn: '便宜的纪念品。', level: 'A2' },
  { id: 'ru-a2-57', word: 'да́льний', meaning: '远的', pos: '形容词', gender: '阳性', exampleRu: 'Да́льний путь.', exampleCn: '遥远的路程。', level: 'A2' },
  { id: 'ru-a2-58', word: 'бли́зкий', meaning: '近的；亲近的', pos: '形容词', gender: '阳性', exampleRu: 'Бли́зкий друг.', exampleCn: '亲近的朋友。', level: 'A2' },
  { id: 'ru-a2-59', word: 'всегда́', meaning: '总是', pos: '副词', gender: '中性', exampleRu: 'Он всегда́ ра́но.', exampleCn: '他总是很早。', level: 'A2' },
  { id: 'ru-a2-60', word: 'никогда́', meaning: '从不', pos: '副词', gender: '中性', exampleRu: 'Я не опа́здываю никогда́.', exampleCn: '我从不迟到。', level: 'A2' },
  { id: 'ru-a2-61', word: 'вчера́', meaning: '昨天', pos: '副词', gender: '中性', exampleRu: 'Вчера́ был дождь.', exampleCn: '昨天下雨了。', level: 'A2' },
  { id: 'ru-a2-62', word: 'проду́кты', meaning: '食品；杂货', pos: '名词', gender: '阴性', exampleRu: 'Я купи́л проду́кты.', exampleCn: '我买了些食品。', level: 'A2', cases: { nom: 'проду́кты', gen: 'проду́ктов', dat: 'проду́ктам', acc: 'проду́кты', ins: 'проду́ктами', pre: 'проду́ктах' } },
]

/**
 * [词库扩充] A1 增量 50 词：原创释义（≤20 字）与教学例句，不抄商业词书；
 * 名词一律带真实六格，重音统一用组合重音 U+0301，动词/形容词不写空 cases。
 */
const RU_A1_EXTRA: RussianWordSeed[] = [
  { id: 'ru-a1-13', word: 'дом', meaning: '房子；家', pos: '名词', gender: '阳性', exampleRu: 'Мой дом недалеко́.', exampleCn: '我家不远。', level: 'A1', cases: { nom: 'дом', gen: 'до́ма', dat: 'до́му', acc: 'дом', ins: 'до́мом', pre: 'до́ме' } },
  { id: 'ru-a1-14', word: 'кот', meaning: '猫（公）', pos: '名词', gender: '阳性', exampleRu: 'Кот спит на сту́ле.', exampleCn: '猫在椅子上睡觉。', level: 'A1', cases: { nom: 'кот', gen: 'кота́', dat: 'коту́', acc: 'кот', ins: 'котом', pre: 'ко́те' } },
  { id: 'ru-a1-15', word: 'соба́ка', meaning: '狗', pos: '名词', gender: '阴性', exampleRu: 'Соба́ка бежи́т во дворе́.', exampleCn: '狗在院子里跑。', level: 'A1', cases: { nom: 'соба́ка', gen: 'соба́ки', dat: 'соба́ке', acc: 'соба́ку', ins: 'соба́кой', pre: 'соба́ке' } },
  { id: 'ru-a1-16', word: 'стол', meaning: '桌子', pos: '名词', gender: '阳性', exampleRu: 'Книга лежи́т на столе́.', exampleCn: '书在桌子上。', level: 'A1', cases: { nom: 'стол', gen: 'стола́', dat: 'столу́', acc: 'стол', ins: 'столом', pre: 'столе́' } },
  { id: 'ru-a1-17', word: 'стул', meaning: '椅子', pos: '名词', gender: '阳性', exampleRu: 'Я сижу́ на сту́ле.', exampleCn: '我坐在椅子上。', level: 'A1', cases: { nom: 'стул', gen: 'сту́ла', dat: 'сту́лу', acc: 'стул', ins: 'сту́лом', pre: 'сту́ле' } },
  { id: 'ru-a1-18', word: 'кни́га', meaning: '书', pos: '名词', gender: '阴性', exampleRu: 'Я чита́ю кни́гу.', exampleCn: '我在读书。', level: 'A1', cases: { nom: 'кни́га', gen: 'кни́ги', dat: 'кни́ге', acc: 'кни́гу', ins: 'кни́гой', pre: 'кни́ге' } },
  { id: 'ru-a1-19', word: 'ру́чка', meaning: '钢笔；小手', pos: '名词', gender: '阴性', exampleRu: 'Он пи́шет ру́чкой.', exampleCn: '他用钢笔写字。', level: 'A1', cases: { nom: 'ру́чка', gen: 'ру́чки', dat: 'ру́чке', acc: 'ру́чку', ins: 'ру́чкой', pre: 'ру́чке' } },
  { id: 'ru-a1-20', word: 'письмо́', meaning: '信', pos: '名词', gender: '中性', exampleRu: 'Я написа́л письмо́.', exampleCn: '我写了一封信。', level: 'A1', cases: { nom: 'письмо́', gen: 'письма́', dat: 'письму́', acc: 'письмо́', ins: 'письмо́м', pre: 'письме́' } },
  { id: 'ru-a1-21', word: 'го́род', meaning: '城市', pos: '名词', gender: '阳性', exampleRu: 'Мой го́род о́чень краси́вый.', exampleCn: '我的城市很美。', level: 'A1', cases: { nom: 'го́род', gen: 'го́рода', dat: 'го́роду', acc: 'го́род', ins: 'го́родом', pre: 'го́роде' } },
  { id: 'ru-a1-22', word: 'парк', meaning: '公园', pos: '名词', gender: '阳性', exampleRu: 'Мы гуля́ем в па́рке.', exampleCn: '我们在公园散步。', level: 'A1', cases: { nom: 'парк', gen: 'па́рка', dat: 'па́рку', acc: 'парк', ins: 'па́рком', pre: 'па́рке' } },
  { id: 'ru-a1-23', word: 'шко́ла', meaning: '学校', pos: '名词', gender: '阴性', exampleRu: 'Дети иду́т в шко́лу.', exampleCn: '孩子们去上学。', level: 'A1', cases: { nom: 'шко́ла', gen: 'шко́лы', dat: 'шко́ле', acc: 'шко́лу', ins: 'шко́лой', pre: 'шко́ле' } },
  { id: 'ru-a1-24', word: 'учи́тель', meaning: '老师', pos: '名词', gender: '阳性', exampleRu: 'Учи́тель объясня́ет уро́к.', exampleCn: '老师在讲课文。', level: 'A1', cases: { nom: 'учи́тель', gen: 'учи́теля', dat: 'учи́телю', acc: 'учи́теля', ins: 'учи́телем', pre: 'учи́теле' } },
  { id: 'ru-a1-25', word: 'учени́к', meaning: '学生', pos: '名词', gender: '阳性', exampleRu: 'Учени́к пи́шет дикта́нт.', exampleCn: '学生在听写。', level: 'A1', cases: { nom: 'учени́к', gen: 'учени́ка', dat: 'учени́ку', acc: 'учени́ка', ins: 'учени́ком', pre: 'учени́ке' } },
  { id: 'ru-a1-26', word: 'брат', meaning: '兄弟', pos: '名词', gender: '阳性', exampleRu: 'Мой брат рабо́тает.', exampleCn: '我哥哥在工作。', level: 'A1', cases: { nom: 'брат', gen: 'бра́та', dat: 'бра́ту', acc: 'бра́та', ins: 'бра́том', pre: 'бра́те' } },
  { id: 'ru-a1-27', word: 'сестра́', meaning: '姐妹', pos: '名词', gender: '阴性', exampleRu: 'Сестра́ чита́ет кни́гу.', exampleCn: '姐姐在看书。', level: 'A1', cases: { nom: 'сестра́', gen: 'сестры́', dat: 'сестре́', acc: 'сестру́', ins: 'сестрой', pre: 'сестре́' } },
  { id: 'ru-a1-28', word: 'оте́ц', meaning: '父亲', pos: '名词', gender: '阳性', exampleRu: 'Оте́ц смотри́т телеви́зор.', exampleCn: '父亲在看电视。', level: 'A1', cases: { nom: 'оте́ц', gen: 'отца́', dat: 'отцу́', acc: 'отца́', ins: 'отцо́м', pre: 'отце́' } },
  { id: 'ru-a1-29', word: 'не́бо', meaning: '天空', pos: '名词', gender: '中性', exampleRu: 'Не́бо си́нее.', exampleCn: '天空是蓝色的。', level: 'A1', cases: { nom: 'не́бо', gen: 'не́ба', dat: 'не́бу', acc: 'не́бо', ins: 'не́бом', pre: 'не́бе' } },
  { id: 'ru-a1-30', word: 'со́лнце', meaning: '太阳', pos: '名词', gender: '中性', exampleRu: 'Со́лнце све́тит я́рко.', exampleCn: '阳光明媚。', level: 'A1', cases: { nom: 'со́лнце', gen: 'со́лнца', dat: 'со́лнцу', acc: 'со́лнце', ins: 'со́лнцем', pre: 'со́лнце' } },
  { id: 'ru-a1-31', word: 'дождь', meaning: '雨', pos: '名词', gender: '阳性', exampleRu: 'Идёт дождь.', exampleCn: '下雨了。', level: 'A1', cases: { nom: 'дождь', gen: 'дождя́', dat: 'дождю́', acc: 'дождь', ins: 'дождём', pre: 'дожде́' } },
  { id: 'ru-a1-32', word: 'снег', meaning: '雪', pos: '名词', gender: '阳性', exampleRu: 'Снег бе́лый.', exampleCn: '雪是白的。', level: 'A1', cases: { nom: 'снег', gen: 'сне́га', dat: 'сне́гу', acc: 'снег', ins: 'сне́гом', pre: 'сне́ге' } },
  { id: 'ru-a1-33', word: 'ве́тер', meaning: '风', pos: '名词', gender: '阳性', exampleRu: 'Ве́тер ду́ет.', exampleCn: '风在吹。', level: 'A1', cases: { nom: 'ве́тер', gen: 'ве́тра', dat: 'ве́тру', acc: 'ве́тер', ins: 'ве́тром', pre: 'ве́тре' } },
  { id: 'ru-a1-34', word: 'зима́', meaning: '冬天', pos: '名词', gender: '阴性', exampleRu: 'Зима́ холо́дная.', exampleCn: '冬天很冷。', level: 'A1', cases: { nom: 'зима́', gen: 'зимы́', dat: 'зиме́', acc: 'зиму́', ins: 'зимой', pre: 'зиме́' } },
  { id: 'ru-a1-35', word: 'ле́то', meaning: '夏天', pos: '名词', gender: '中性', exampleRu: 'Ле́то тёплое.', exampleCn: '夏天很暖和。', level: 'A1', cases: { nom: 'ле́то', gen: 'ле́та', dat: 'ле́ту', acc: 'ле́то', ins: 'ле́том', pre: 'ле́те' } },
  { id: 'ru-a1-36', word: 'весна́', meaning: '春天', pos: '名词', gender: '阴性', exampleRu: 'Весна́ пришла́.', exampleCn: '春天来了。', level: 'A1', cases: { nom: 'весна́', gen: 'весны́', dat: 'весне́', acc: 'весну́', ins: 'весно́й', pre: 'весне́' } },
  { id: 'ru-a1-37', word: 'о́сень', meaning: '秋天', pos: '名词', gender: '阴性', exampleRu: 'О́сень дождли́вая.', exampleCn: '秋天多雨。', level: 'A1', cases: { nom: 'о́сень', gen: 'о́сени', dat: 'о́сени', acc: 'о́сень', ins: 'о́сенью', pre: 'о́сени' } },
  { id: 'ru-a1-38', word: 'у́тро', meaning: '早晨', pos: '名词', gender: '中性', exampleRu: 'У́тро ти́хое.', exampleCn: '清晨很安静。', level: 'A1', cases: { nom: 'у́тро', gen: 'у́тра', dat: 'у́тру', acc: 'у́тро', ins: 'у́тром', pre: 'у́тре' } },
  { id: 'ru-a1-39', word: 'ве́чер', meaning: '晚上', pos: '名词', gender: '阳性', exampleRu: 'Ве́чером я чита́ю.', exampleCn: '晚上我读书。', level: 'A1', cases: { nom: 'ве́чер', gen: 'ве́чера', dat: 'ве́черу', acc: 'ве́чер', ins: 'ве́чером', pre: 'ве́чере' } },
  { id: 'ru-a1-40', word: 'день', meaning: '白天；日', pos: '名词', gender: '阳性', exampleRu: 'Сего́дня хоро́ший день.', exampleCn: '今天是好日子。', level: 'A1', cases: { nom: 'день', gen: 'дня', dat: 'дню', acc: 'день', ins: 'днём', pre: 'дне' } },
  { id: 'ru-a1-41', word: 'ночь', meaning: '夜晚', pos: '名词', gender: '阴性', exampleRu: 'Ночь те́мная.', exampleCn: '夜里很黑。', level: 'A1', cases: { nom: 'ночь', gen: 'но́чи', dat: 'но́чи', acc: 'ночь', ins: 'но́чью', pre: 'но́чи' } },
  { id: 'ru-a1-42', word: 'рука́', meaning: '手；臂', pos: '名词', gender: '阴性', exampleRu: 'Он держи́т кни́гу в руке́.', exampleCn: '他手里拿着书。', level: 'A1', cases: { nom: 'рука́', gen: 'руки́', dat: 'руке́', acc: 'ру́ку', ins: 'руко́й', pre: 'руке́' } },
  { id: 'ru-a1-43', word: 'нога́', meaning: '腿；脚', pos: '名词', gender: '阴性', exampleRu: 'Нога́ боли́т.', exampleCn: '腿疼。', level: 'A1', cases: { nom: 'нога́', gen: 'ноги́', dat: 'ноге́', acc: 'но́гу', ins: 'ного́й', pre: 'ноге́' } },
  { id: 'ru-a1-44', word: 'голова́', meaning: '头', pos: '名词', gender: '阴性', exampleRu: 'Голова́ боли́т.', exampleCn: '头疼。', level: 'A1', cases: { nom: 'голова́', gen: 'головы́', dat: 'голове́', acc: 'го́лову', ins: 'голово́й', pre: 'голове́' } },
  { id: 'ru-a1-45', word: 'молоко́', meaning: '牛奶', pos: '名词', gender: '中性', exampleRu: 'Я пью́ молоко́.', exampleCn: '我喝牛奶。', level: 'A1', cases: { nom: 'молоко́', gen: 'молока́', dat: 'молоку́', acc: 'молоко́', ins: 'молоко́м', pre: 'молоке́' } },
  { id: 'ru-a1-46', word: 'чай', meaning: '茶', pos: '名词', gender: '阳性', exampleRu: 'Да́йте мне ча́ю.', exampleCn: '给我来点茶。', level: 'A1', cases: { nom: 'чай', gen: 'ча́я', dat: 'ча́ю', acc: 'чай', ins: 'ча́ем', pre: 'ча́е' } },
  { id: 'ru-a1-47', word: 'суп', meaning: '汤', pos: '名词', gender: '阳性', exampleRu: 'Суп гото́в.', exampleCn: '汤好了。', level: 'A1', cases: { nom: 'суп', gen: 'су́па', dat: 'су́пу', acc: 'суп', ins: 'су́пом', pre: 'су́пе' } },
  { id: 'ru-a1-48', word: 'я́блоко', meaning: '苹果', pos: '名词', gender: '中性', exampleRu: 'Я ем я́блоко.', exampleCn: '我在吃苹果。', level: 'A1', cases: { nom: 'я́блоко', gen: 'я́блока', dat: 'я́блоку', acc: 'я́блоко', ins: 'я́блоком', pre: 'я́блоке' } },
  { id: 'ru-a1-49', word: 'де́ло', meaning: '事情；工作', pos: '名词', gender: '中性', exampleRu: 'Это ва́жное де́ло.', exampleCn: '这是重要的事。', level: 'A1', cases: { nom: 'де́ло', gen: 'де́ла', dat: 'де́лу', acc: 'де́ло', ins: 'де́лом', pre: 'де́ле' } },
  { id: 'ru-a1-50', word: 'смотре́ть', meaning: '看；观看', pos: '动词', gender: '中性', exampleRu: 'Я смотрю́ телеви́зор.', exampleCn: '我在看电视。', level: 'A1' },
  { id: 'ru-a1-51', word: 'слу́шать', meaning: '听', pos: '动词', gender: '中性', exampleRu: 'Он слу́шает му́зыку.', exampleCn: '他在听音乐。', level: 'A1' },
  { id: 'ru-a1-52', word: 'открыва́ть', meaning: '打开', pos: '动词', gender: '中性', exampleRu: 'Открой окно́.', exampleCn: '把窗户打开。', level: 'A1' },
  { id: 'ru-a1-53', word: 'закрыва́ть', meaning: '关上', pos: '动词', gender: '中性', exampleRu: 'Закрой дверь.', exampleCn: '把门关上。', level: 'A1' },
  { id: 'ru-a1-54', word: 'брать', meaning: '拿；取', pos: '动词', gender: '中性', exampleRu: 'Возьми́ кни́гу.', exampleCn: '拿起书。', level: 'A1' },
  { id: 'ru-a1-55', word: 'дава́ть', meaning: '给', pos: '动词', gender: '中性', exampleRu: 'Дай мне ру́чку.', exampleCn: '给我钢笔。', level: 'A1' },
  { id: 'ru-a1-56', word: 'бежа́ть', meaning: '跑', pos: '动词', gender: '中性', exampleRu: 'Ребёнок бежи́т.', exampleCn: '孩子在跑。', level: 'A1' },
  { id: 'ru-a1-57', word: 'спать', meaning: '睡觉', pos: '动词', gender: '中性', exampleRu: 'Я сплю́ но́чью.', exampleCn: '我夜里睡觉。', level: 'A1' },
  { id: 'ru-a1-58', word: 'рабо́тать', meaning: '工作', pos: '动词', gender: '中性', exampleRu: 'Она́ рабо́тает в шко́ле.', exampleCn: '她在学校工作。', level: 'A1' },
  { id: 'ru-a1-59', word: 'но́вый', meaning: '新的', pos: '形容词', gender: '阳性', exampleRu: 'Это но́вый дом.', exampleCn: '这是新房子。', level: 'A1' },
  { id: 'ru-a1-60', word: 'ста́рый', meaning: '旧的；老的', pos: '形容词', gender: '阳性', exampleRu: 'Ста́рый друг лу́чше.', exampleCn: '老朋友更好。', level: 'A1' },
  { id: 'ru-a1-61', word: 'ма́ленький', meaning: '小的', pos: '形容词', gender: '阳性', exampleRu: 'Ма́ленький кот.', exampleCn: '小猫。', level: 'A1' },
  { id: 'ru-a1-62', word: 'краси́вый', meaning: '漂亮的', pos: '形容词', gender: '阳性', exampleRu: 'Краси́вый го́род.', exampleCn: '漂亮的城市。', level: 'A1' },
  { id: 'ru-a1-63', word: 'сего́дня', meaning: '今天', pos: '副词', gender: '中性', exampleRu: 'Сего́дня понеде́льник.', exampleCn: '今天是星期一。', level: 'A1' },
  { id: 'ru-a1-64', word: 'за́втра', meaning: '明天', pos: '副词', gender: '中性', exampleRu: 'За́втра бу́дет дождь.', exampleCn: '明天有雨。', level: 'A1' },
  { id: 'ru-a1-65', word: 'здесь', meaning: '这里', pos: '副词', gender: '中性', exampleRu: 'Я здесь.', exampleCn: '我在这里。', level: 'A1' },
]

/**
 * 把用户契约的俄语词条适配成既有 WordEntry。
 * - word 用 NFD 分解去重音 → 非重音形式，findWord 可命中；wordAccented 保留原词；
 * - examples[0]=exampleRu（S1/S2 展示俄语例句）、examples[1]=exampleCn；
 * - meaningZh=meaning（中文释义）、pos 拼上 gender（俄语性数信息不丢）、cefr=level。
 */
/**
 * [й/и 识别 Bug 修复] 只剥「重音符号」（U+0301 acute 等），必须保留 U+0306 短音符。
 * 原因：й 的 NFD 分解 = и(U+0438) + 短音符(U+0306)，而 U+0306 落在 \u0300-\u036f 区间。
 * 旧实现无条件剥离该区间 → й 被误抹成 и，答案词从源头就错了（S3 永远判「й 写成 и」）。
 * 这里先把短音符保护成占位符，剥完重音再还原，最后统一回 NFC。
 */
const BREVE = '\u0306'
function stripStress(word: string): string {
  return word.normalize('NFD')
    .replace(new RegExp(BREVE, 'g'), '\u0000')       // 保护 й 的短音符
    .replace(/[\u0300-\u036f]/g, '')                  // 只去掉真正的重音
    .replace(/\u0000/g, BREVE)                        // 还原短音符
    .normalize('NFC')                                 // и+ breve 合回预组合 й
}

function toWordEntry(seed: RussianWordSeed, deck: RussianDeckId): WordEntry {
  const plain = stripStress(seed.word)
  return {
    word: plain,
    phonetic: '',
    pos: `${seed.pos} · ${seed.gender}`,
    meaningZh: seed.meaning,
    meaningEn: seed.meaning,
    tags: [deck, 'ru', `level:${seed.level}`],
    cefr: seed.level,
    examples: [seed.exampleRu, seed.exampleCn],
    // [词库扩充] 配图线索不含中文释义：西里尔词走不到 wordMedia 的英文主题正则，
    // 用通用英文线索避免把中文塞进 imageQuery，emoji/SVG 兜底照常工作。
    imageQuery: `simple russian illustration for ${plain}`,
    imageAlt: `Illustration for ${plain}`,
    imageUrl: '',
    collocations: [seed.word, plain],
    pronunciationTip: `俄语重音：${seed.word}`,
    // 用户契约字段（可选扩展，旧词库无此字段）
    language: 'ru',
    wordAccented: seed.word,
    gender: seed.gender,
    level: seed.level,
    // [S2 语法卡] 名词六格原样带出；动词/形容词 seed 无 cases 则 undefined，不写空壳
    ...(seed.cases ? { cases: seed.cases } : {}),
  }
}

export const RU_A1_SEED: WordEntry[] = [...RU_A1_SEEDS, ...RU_A1_EXTRA].map((s) => toWordEntry(s, 'ru_a1'))
export const RU_A2_SEED: WordEntry[] = [...RU_A2_SEEDS, ...RU_A2_EXTRA].map((s) => toWordEntry(s, 'ru_a2'))

/** 原始契约结构导出，供冒烟逐字核对用户要求的字段 */
export const RUSSIAN_SEEDS_RAW: RussianWordSeed[] = [...RU_A1_SEEDS, ...RU_A1_EXTRA, ...RU_A2_SEEDS, ...RU_A2_EXTRA]
