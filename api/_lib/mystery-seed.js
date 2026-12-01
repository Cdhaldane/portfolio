// The house case for NIGHTCAP: hand-written, and served on any night the
// pipeline has nothing ready (first deploy, no API key, a run of rejected
// drafts). It must pass sanitizeCase() like anything Claude writes, and it
// doubles as the fixture the tests play through.
//
// How it's solved: the almond syrup went into the nightcap while Desmond
// was in the cellar (F2, F6, F11), and the EpiPen went into the alley bin
// (F3) at 1:05, dropped by a woman in a long tan coat (F9). Lucie wears a
// black puffer and never went out (F12); Nadia's coat is red (F14); Imogen's
// camel coat was dripping with snow at 1:10 although she swears she never
// left the office (F13). The motive is the forged mortgage only she could
// have signed (F7, F16, F17).

const LARKSPUR = {
  title: "Last Call at the Larkspur",
  tagline: "Every night after close, Desmond Vale drank the same nightcap. Tonight it drank him back.",
  setting: {
    place: "The Larkspur, a speakeasy-style cocktail bar in Toronto's Junction",
    when: "A snowy Friday in December, just after closing",
    description:
      "A narrow room of brass, green leather and low light, with a long bar out front, a back hallway leading to the office, a storeroom, the washrooms and a cellar hatch, and a side door that opens onto a snowy alley.",
  },
  victim: {
    name: "Desmond Vale",
    age: 52,
    role: "Owner of the Larkspur",
    description: "Charming, exacting and tight with money. He built the Larkspur from nothing and checked every receipt himself.",
  },
  briefing:
    "Desmond Vale collapsed at his own bar at 1:20 am, minutes after finishing his nightcap, and died before the paramedics could save him. The front door had been locked since 12:15. Four people were still inside with him: his head bartender, his nephew, a server and his business partner. His accountant had left an hour earlier. Nobody has gone home yet.",
  scene:
    "Desmond lay on the floor beside the end of the bar, his empty nightcap glass on the bar top above him. His overcoat lay on the hallway floor with its pockets turned out, where Nadia dropped it after searching it for his EpiPen.",
  commonKnowledge: [
    "The Larkspur stopped serving at 11:45 pm and locked the front door at 12:15 am.",
    "It snowed all night; the alley behind the bar was white by midnight.",
    "Every night after close, Desmond drank the same nightcap, a Vieux Carre that Nadia mixed for him.",
    "Desmond had a severe tree-nut allergy and always kept an EpiPen in his coat pocket. Everyone at the Larkspur knew.",
    "Desmond's coat hung on the hooks in the back office, next to Imogen's.",
    "After 12:22 am the only people inside were Desmond, Nadia, Theo, Lucie and Imogen.",
    "Desmond collapsed at the bar at about 1:20 am. Nadia ran to the office for his EpiPen, but it wasn't in his coat. She called 911 at 1:22, the paramedics arrived at 1:31, and he was pronounced dead at 1:40.",
    "The side door in the back hallway opens onto the alley, where the recycling bins are.",
  ],
  suspects: [
    {
      id: "A",
      name: "Nadia Okafor",
      age: 34,
      role: "Head bartender",
      relation: "Ran Desmond's bar for six years and mixed his nightcap every night",
      look: "Rolled sleeves, a pencil behind one ear, and the stillest hands in the room",
      voice: "Dry, precise, a bartender's patience; answers exactly what she is asked and no more",
      claim:
        "I made Desmond's Vieux Carre at ten to one, same as every night, and left it at the end of the bar. Then I counted tips in the storeroom until I heard him fall. I didn't touch anything with nuts in it.",
      truth:
        "Nadia mixed the nightcap at 12:50 with no almond in it and set it at the end of the bar. The orgeat bottle was in the service well at that moment. She counted tips in the storeroom from 12:52 until she heard Desmond fall at about 1:20. She ran to the office for his EpiPen, found his coat pocket empty, and called 911. Only afterwards did she notice the orgeat bottle standing on the bar top beside his glass. At about 12:40 she heard Desmond shout in the office. Her secret: she's leaving in January to open her own bar and taking the Larkspur's menu with her. Desmond found out on Wednesday and threatened to sue.",
      hiding: "That she's leaving to open a rival bar with the Larkspur's menu, and that Desmond threatened to sue her. She is afraid it makes her look guilty.",
      pressure:
        "If asked directly about her plans or about a lawsuit, she admits it with a sigh and points out that you don't kill a man over a cocktail menu.",
    },
    {
      id: "B",
      name: "Theo Vale",
      age: 26,
      role: "Barback",
      relation: "Desmond's nephew, hired as a favour to his sister",
      look: "Lanky, a knit toque he never takes off, and a cold he keeps sniffing about",
      voice: "Talks too fast, a little defensive, calls his uncle 'Dez'",
      claim:
        "I was cleaning up behind the bar, then I went out back for a smoke around one. I came in when Nadia started yelling. Me and Dez were fine.",
      truth:
        "At about 12:30 Desmond caught Theo taking cash from the till and told him he was finished at the Larkspur. Theo sulked behind the bar, saw Desmond go down to the cellar at about 12:55, and a minute later went out the side door to smoke at the far end of the alley. Around 1:05 he saw a woman in a long, light tan coat come out of the side door, drop something into the recycling bin and go back inside. It was dark and snowing and he didn't see her face; he assumed it was Lucie taking out recycling. He came back in at about 1:12.",
      hiding: "That his uncle caught him stealing from the till tonight and fired him.",
      pressure:
        "If someone mentions the till or money, he gets defensive, then admits it and insists he would never hurt Dez, who was the only family who gave him a chance.",
    },
    {
      id: "C",
      name: "Lucie Tremblay",
      age: 29,
      role: "Cocktail server",
      relation: "Worked the floor for two years; Desmond had just cut her shifts",
      look: "Hair in a messy bun, sneakers, a mop bucket she hasn't let go of",
      voice: "Warm and chatty, wanders off topic, notices everything about people",
      claim:
        "I was mopping the washrooms from quarter to one until about quarter after. I never went out back. I only came running when Nadia screamed.",
      truth:
        "Lucie mopped the washrooms from 12:45 to 1:15 and never went outside. She wears a black puffer jacket. At about 12:30 she overheard Desmond tell Theo 'You're done here' by the till. At about 1:10, carrying her bucket past the office, she saw Imogen's long camel coat on its hook, dripping with melting snow, and Imogen at the desk. She knows Nadia's coat is a red parka. Her secret: last week Desmond gave her a written warning and cut her shifts after a customer complaint.",
      hiding: "The written warning and her cut shifts. She is embarrassed, not guilty.",
      pressure: "If asked how she got on with Desmond, she admits the warning, rolls her eyes, and says half the staff had one.",
    },
    {
      id: "D",
      name: "Marcus Bell",
      age: 41,
      role: "The Larkspur's accountant",
      relation: "Kept the books for eight years and was Desmond's friend from university",
      look: "Pressed grey suit, reading glasses on a cord, a rideshare app open on his phone",
      voice: "Careful and formal, chooses every word, hates speculating",
      claim:
        "I stopped in for a drink and to talk to Desmond about the books, and I left at about twenty past twelve. My ride picked me up out front. I wasn't here when it happened.",
      truth:
        "Marcus left at 12:22 am and was home by 12:50. On Thursday Desmond showed him a second mortgage on the Larkspur signed with Desmond's name, a signature Desmond swore he never made. As owners, only Desmond and Imogen had access to the bank and the mortgage papers. Desmond told Marcus he knew who had done it and would give them until Monday. Marcus also owes Desmond $20,000 from a personal loan, which he is ashamed of.",
      hiding: "The $20,000 he owed Desmond.",
      pressure:
        "If asked about money between them, he admits the loan stiffly and says Desmond had never once asked for it back. If asked who could have forged the signature, he says only the two owners could have, and lets the detective finish the thought.",
    },
    {
      id: "E",
      name: "Imogen Pryce",
      age: 47,
      role: "Business partner",
      relation: "Silent partner who owns 40% of the Larkspur and is rarely there",
      look: "A sharp silver bob, a gold signet ring, and a lawyer's composure",
      voice: "Cool, polished and condescending; answers questions with questions when cornered",
      claim:
        "I was in the office going through the quarter's books from about half past twelve until Nadia screamed. I didn't leave that room once. Frankly, I barely know where they keep anything behind the bar.",
      truth:
        "Imogen forged Desmond's signature on a second mortgage to cover her own investment losses. At about 12:40 in the office, Desmond told her he knew and shouted that she had until Monday before he went to the police. At about 1:00, with Desmond in the cellar, Nadia in the storeroom, Lucie in the washrooms and Theo outside, Imogen took the EpiPen from Desmond's coat and put on her camel coat. At about 1:02 she poured orgeat from the service well into the waiting nightcap and left the bottle on the bar top. At about 1:05 she went out the side door, dropped the EpiPen in the recycling bin and came back in, hanging her snowy coat back on its hook. Desmond came up at 1:15, drank the nightcap and collapsed at 1:20.",
      hiding: "Everything: the forgery, the threat, and that she left the office.",
      pressure:
        "Confronted with her wet coat or the woman seen in the alley, she suddenly remembers stepping out for 'one minute of air', a new story, but she never admits the bin, the syrup or the EpiPen, and she never confesses. If asked about the argument, she says it was about the renovation budget.",
    },
  ],
  facts: [
    { id: "F1", text: "Desmond died of a severe allergic reaction at about 1:20 am. He had a known tree-nut allergy.", source: "file", trigger: "", key: false },
    { id: "F2", text: "Desmond's nightcap glass smelled strongly of almond, and the bar's almond syrup (orgeat) bottle was found on the bar top beside it.", source: "file", trigger: "", key: true },
    { id: "F3", text: "Desmond's EpiPen was missing from his coat; police found it in the recycling bin in the alley behind the bar.", source: "file", trigger: "", key: true },
    { id: "F4", text: "Marcus Bell's rideshare receipt shows he was picked up outside the Larkspur at 12:22 am.", source: "file", trigger: "", key: false },
    { id: "F5", text: "Nadia made Desmond's nightcap at 12:50 with no almond in it, left it at the end of the bar, and counted tips in the storeroom until she heard him fall at about 1:20.", source: "A", trigger: "asked about the nightcap or where she was after closing", key: false },
    { id: "F6", text: "At 12:50 the orgeat bottle was in its place in the service well. Nadia didn't move it; after Desmond collapsed she noticed it standing on the bar top beside his glass.", source: "A", trigger: "asked about the almond syrup, the orgeat or the bottle", key: true },
    { id: "F7", text: "At about 12:40 Nadia heard Desmond shout in the office: 'You have until Monday, then I'm calling the police.' Imogen was the only other person in there.", source: "A", trigger: "asked about any argument, the office, Desmond's mood or Imogen", key: true },
    { id: "F8", text: "Nadia is leaving in January to open her own bar with the Larkspur's cocktail menu. Desmond found out and threatened to sue her.", source: "A", trigger: "pressed about her future, her plans or how she really got on with Desmond", key: false },
    { id: "F9", text: "At about 1:05 Theo, smoking at the far end of the alley, saw a woman in a long, light tan coat drop something into the recycling bin and go back in through the side door. He assumed it was Lucie.", source: "B", trigger: "asked about the alley, his smoke break or anything he saw outside", key: true },
    { id: "F10", text: "Desmond caught Theo taking cash from the till at about 12:30 and told him he was finished at the Larkspur.", source: "B", trigger: "pressed about money, the till or his argument with Desmond", key: false },
    { id: "F11", text: "Theo saw Desmond go down to the cellar at about 12:55. Desmond didn't come back up until about 1:15.", source: "B", trigger: "asked where Desmond was or when he last saw him before he collapsed", key: true },
    { id: "F12", text: "Lucie mopped the washrooms from 12:45 to 1:15 and never went outside. Her coat is a black puffer jacket.", source: "C", trigger: "asked where she was, about the recycling, or what she was wearing", key: true },
    { id: "F13", text: "At about 1:10 Lucie saw Imogen's long camel coat on its hook in the office, dripping with melting snow.", source: "C", trigger: "asked about the office, about Imogen, or whether she noticed anything odd", key: true },
    { id: "F14", text: "Nadia's winter coat is a red parka.", source: "C", trigger: "asked what people wear or about anyone's coat", key: true },
    { id: "F15", text: "At about 12:30 Lucie overheard Desmond tell Theo 'You're done here' by the till.", source: "C", trigger: "asked about Theo or any argument that night", key: false },
    { id: "F16", text: "On Thursday Desmond showed Marcus a second mortgage on the Larkspur signed with Desmond's name, a signature Desmond swore he never made.", source: "D", trigger: "asked about the business, its finances or why Desmond wanted to see him", key: true },
    { id: "F17", text: "Only Desmond and Imogen, as the two owners, had access to the Larkspur's bank and mortgage papers.", source: "D", trigger: "asked who could have forged the signature, or about Imogen and the business", key: true },
    { id: "F18", text: "Marcus owed Desmond $20,000 from a personal loan.", source: "D", trigger: "pressed about money between him and Desmond", key: false },
    { id: "F19", text: "Imogen admits she and Desmond argued in the office at about 12:40, but says it was about the renovation budget.", source: "E", trigger: "confronted about an argument with Desmond", key: false },
    { id: "F20", text: "Imogen says she stepped out of the office for 'one minute of air' at some point, after first insisting she never left.", source: "E", trigger: "confronted with the wet coat or the woman seen in the alley", key: false },
  ],
  motives: [
    "To stop Desmond reporting a forged mortgage to the police",
    "Revenge for being caught stealing and fired",
    "To stop a lawsuit over a rival bar and a stolen menu",
    "Anger over a written warning and lost shifts",
  ],
  solution: {
    killer: "E",
    motive: 0,
    method:
      "While Desmond was in the cellar and Nadia was counting tips, Imogen took the EpiPen from his coat, poured the bar's almond syrup into his waiting nightcap, and dumped the EpiPen in the alley recycling bin.",
    timeline: [
      { time: "12:15 am", event: "The Larkspur locks its front door." },
      { time: "12:22 am", event: "Marcus leaves in a rideshare." },
      { time: "12:30 am", event: "Desmond catches Theo at the till and fires him. Imogen settles into the office." },
      { time: "12:40 am", event: "In the office, Desmond tells Imogen she has until Monday before he calls the police about the forged mortgage." },
      { time: "12:45 am", event: "Lucie starts mopping the washrooms." },
      { time: "12:50 am", event: "Nadia mixes the nightcap, leaves it at the end of the bar, and goes to count tips." },
      { time: "12:55 am", event: "Desmond goes down to the cellar." },
      { time: "12:56 am", event: "Theo goes out to the far end of the alley to smoke." },
      { time: "1:00 am", event: "Imogen takes the EpiPen from Desmond's coat and puts on her own." },
      { time: "1:02 am", event: "Imogen pours orgeat into the waiting nightcap and leaves the bottle on the bar top." },
      { time: "1:05 am", event: "Imogen, in her camel coat, drops the EpiPen in the recycling bin and slips back inside." },
      { time: "1:10 am", event: "Lucie sees Imogen's coat dripping with snow on the office hook." },
      { time: "1:15 am", event: "Desmond comes up from the cellar and drinks his nightcap." },
      { time: "1:20 am", event: "Desmond collapses; his EpiPen is gone." },
      { time: "1:40 am", event: "Desmond is pronounced dead." },
    ],
    proof: [
      { fact: "F6", why: "The syrup was moved after 12:50, so the drink was poisoned after Nadia made it." },
      { fact: "F11", why: "Desmond was in the cellar from 12:55 to 1:15, leaving the drink unattended." },
      { fact: "F9", why: "Whoever dumped the EpiPen was a woman in a long tan coat." },
      { fact: "F12", why: "Lucie wears a black puffer and never went outside." },
      { fact: "F14", why: "Nadia's coat is red, so she wasn't the woman in tan." },
      { fact: "F13", why: "Imogen's camel coat was soaked with snow at 1:10, though she swears she never left the office." },
      { fact: "F16", why: "Desmond had found a mortgage forged in his name." },
      { fact: "F17", why: "Only Imogen could have forged it." },
      { fact: "F7", why: "Desmond gave her until Monday before going to the police." },
    ],
    story:
      "Imogen Pryce had forged Desmond's signature on a second mortgage to cover her own losses, and on Thursday he found it. At 12:40 he told her so, and gave her until Monday before he went to the police.\n\nShe didn't wait. When Desmond went down to the cellar and Nadia went to count tips, Imogen lifted the EpiPen from his coat, poured the bar's almond syrup into the nightcap waiting at the end of the bar, and slipped out the side door to bury the pen in the recycling. Theo saw a woman in a long tan coat at the bin; it wasn't Lucie in her black puffer, and it wasn't Nadia in her red parka. Ten minutes later Imogen's camel coat was dripping on its hook, and she was swearing she'd never left the room.",
  },
};

module.exports = { LARKSPUR };
