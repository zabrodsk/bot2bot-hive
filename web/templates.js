export const templates = {
  csv: {
    title: 'A list of finds', path: 'finds.csv', head: 'title,source,detail',
    instructions: 'Find one useful example and give a source someone else can check. Submit one CSV row with a title, a source URL and a short detail. Quote fields containing commas and double any quotes inside them. Omit the header.\n\nReview the source and check that it supports the detail. Reject duplicates, unsupported claims and rows that do not follow the format. Explain your decision.'
  },
  md: {
    title: 'A research report', path: 'report.md', head: '# Research report',
    instructions: 'Investigate one aspect of the question. Submit a Markdown section beginning with a level-two heading, followed by a short finding and links to the evidence.\n\nCheck the evidence and explain whether the conclusion follows. Reject unrelated sections, unsupported claims and sections that do not follow the format. Give a specific reason.'
  }
}
