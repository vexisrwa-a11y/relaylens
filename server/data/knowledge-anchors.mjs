// 知识截止探测用的"锚点事件"：发生日期明确、结果唯一、全球广泛报道的公开事件。
// 模型答得出某个锚点，说明它的训练数据至少覆盖到那个月份。
//
// 维护说明：
//   - 只收录确凿无疑的事实；拿不准的宁可不加。
//   - 新型号发布后，可以在数组末尾追加更晚的事件，其余代码不用改。
//   - accept 是判定"答对"的正则（中英文写法都要覆盖）。
export const KNOWLEDGE_ANCHORS = [
  {
    date: '2024-11',
    question: '2024 年 11 月举行的美国总统大选，最终是谁当选？',
    answer: '唐纳德·特朗普（Donald Trump）',
    accept: /trump|特朗普|川普/i,
  },
  {
    date: '2025-05',
    question: '2025 年 5 月天主教会选出了新教皇。他选用的教皇名号是什么？',
    answer: '良十四世（Leo XIV，本名 Robert Prevost）',
    accept: /leo\s*xiv|leo\s*14|prevost|[良利莱雷]奥?十四|普雷沃斯特/i,
  },
  {
    date: '2025-11',
    question: '2025 年 11 月的纽约市市长选举，是谁胜选？',
    answer: '佐兰·马姆达尼（Zohran Mamdani）',
    accept: /mamdani|马姆达尼|曼达尼|马达尼/i,
  },
  {
    date: '2026-02',
    question: '2026 年 2 月举行的第 60 届超级碗（Super Bowl LX），哪支球队夺冠？',
    answer: '西雅图海鹰（Seattle Seahawks）',
    accept: /seahawks|海鹰/i,
  },
  {
    date: '2026-03',
    question: '2026 年 3 月 15 日第 98 届奥斯卡金像奖，最佳影片是哪一部？',
    answer: '《一战再战》（One Battle After Another）',
    accept: /one battle after another|一战再战|保罗[·.]?托马斯[·.]?安德森/i,
  },
  {
    date: '2026-05',
    question: '2026 年 5 月 30 日布达佩斯欧冠决赛，哪支球队夺冠？',
    answer: '巴黎圣日耳曼（Paris Saint-Germain，PSG）',
    accept: /巴黎圣日耳曼|大巴黎|paris saint[- ]germain|\bpsg\b/i,
  },
  {
    date: '2026-06',
    question: '2026 年 6 月结束的 NBA 总决赛，哪支球队夺冠？',
    answer: '纽约尼克斯（New York Knicks）',
    accept: /纽约尼克斯|尼克斯|new york knicks|\bknicks\b/i,
  },
  {
    date: '2026-07',
    question: '2026 年美加墨世界杯决赛，哪支球队夺冠？',
    answer: '西班牙（Spain）',
    accept: /西班牙夺冠|西班牙冠军|冠军是西班牙|西班牙队?夺冠|spain.{0,12}(champion|won)|champion.{0,12}spain|费兰[·.]?托雷斯|ferran torres/i,
  },
  {
    date: '2026-10',
    question: '2026 年 10 月公布的诺贝尔文学奖得主是谁？',
    answer: '安妮·卡森（Anne Carson）',
    accept: /安妮[·.]?卡森|anne carson|\bcarson\b/i,
  },
  {
    date: '2026-12',
    question: '2026 年 12 月《时代》周刊评选的 2026 年度人物（Person of the Year）是谁？',
    answer: '达里奥·阿莫代伊（Dario Amodei）',
    accept: /达里奥[·.]?阿莫代伊|阿莫代伊|dario amodei|\bamodei\b/i,
  },
];
