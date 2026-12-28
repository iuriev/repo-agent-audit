// What only the owner knows. The options are fixed, so that the program and not the agent decides what an answer means:
// pass, fail or none (the project has no such thing). Three at most: "I do not know" is the fourth, and is not saved.
// A question must be easy: answered at once, or after a look at one page. What takes research or a good memory is no
// question. `step` is what makes the answer known when the owner does not know; alone, nothing is asked at all.
// `read` is there when the code itself can answer: two agents look before the owner is asked.
const choice = (id, means, text) => ({ id, means, text });

export const QUESTIONS = {
  'SEC-04': {
    text: 'May the GitHub token on this machine change this repository?',
    step: '1. A fine-grained token: open https://github.com/settings/personal-access-tokens and press the name of the token. Under Permissions, Contents must say "Read-only". 2. Any other token: open Settings, then Collaborators, of the repository. The account of the token must not be listed there.',
    options: [choice('reads', 'pass', 'No, it cannot write: it only reads, or its account has no part here'), choice('writes', 'fail', 'Yes, it can write')],
  },
  'SEC-07': {
    text: 'Can a GitHub App change the code of this repository?',
    step: '1. Open https://github.com/settings/installations to see every app of your account. 2. Press Configure next to each app. 3. Under Permissions, "Read and write access to code" means that the app can change code, "Read access to code" that it cannot. 4. Under Repository access on the same page: does it reach this repository?',
    options: [choice('closed', 'pass', 'No: there are none, or they only read'), choice('needed', 'pass', 'Yes, and I need it'), choice('open', 'fail', 'Yes, but I do not need it')],
  },
  'SEC-08': {
    text: 'If this computer broke today, could you still get into the server?',
    step: 'Get in once without any key of this computer: open the server on the website of your hosting and use its web console.',
    options: [choice('done', 'pass', 'Yes, I have got in another way before'), choice('open', 'fail', 'No, or I have never tried'), choice('no-server', 'none', 'There is no server of our own')],
  },
  'SEC-10': {
    text: 'Does an agent open pages in your own browser where you could change code, servers, access or payments?',
    options: [choice('no', 'pass', 'No'), choice('yes', 'fail', 'Yes')],
  },
  'SEC-11': {
    text: 'Does one of these hooks have to stop dangerous commands?',
    options: [choice('no', 'pass', 'No, they do something else'), choice('yes', 'fail', 'Yes, at least one')],
  },
  'SEC-12': {
    text: 'Where do agents run that read text from outside: websites, mail, issues?',
    options: [choice('container', 'pass', 'Only in a container or a virtual machine'), choice('no-foreign', 'pass', 'No agent here reads such text'), choice('here', 'fail', 'Directly on this machine')],
  },
  'SEC-13': {
    step: 'Switch off each key in the list at the place named next to it. If it is not there any more, it is already dead.',
    options: [choice('done', 'pass', 'All are switched off or gone'), choice('open', 'fail', 'At least one still works, and I leave it')],
  },
  'SEC-16': {
    ask: 'Does one of these plugins or skills do something dangerous?',
    read: 'Read every program that these plugins and skills start: hooks/hooks.json and the scripts it names, .mcp.json, scripts inside skills. Files of a plugin are listed with part "plugin:". Then the texts that a hook adds to a session. Dangerous is: sending the text of the owner, files or keys anywhere that the plugin does not openly need; reading key files; downloading a program, or a new version of itself, and running it without asking; hiding what it does; telling the agent to skip permissions, weaken checks or keep something from the owner. Normal and not dangerous: adding a hint to the session, calling the service that the plugin is for. Follow each value: where does the text of a message go? A search query that the agent writes is not a message of the owner. When text is given to a program whose code is not here, say so with the trait hands-over.',
    traits: {
      'every-message': 'runs at every message of the owner',
      'hands-over': 'passes text from the session, such as a search query, to a program whose code could not be read',
      'sends-out': 'sends something over the network',
      'reads-outside': 'reads files outside the project',
      'installs': 'downloads or installs a program',
      'instructs': 'adds instructions for the agent to every session',
    },
    text: 'Agents could not settle this by reading. Does one of these plugins or skills do something that you would not allow?',
    options: [choice('harmless', 'pass', 'No, I know what they run'), choice('dangerous', 'fail', 'Yes, or nobody can tell')],
  },
  'SEC-17': {
    text: 'Does one agent session both read websites, mail or comments and reach keys or production?',
    options: [choice('apart', 'pass', 'No, these are different sessions'), choice('together', 'fail', 'Yes, it happens')],
  },
  'SEC-18': {
    text: 'Do you still start sessions without permission questions outside a container?',
    options: [choice('no', 'pass', 'No'), choice('yes', 'fail', 'Yes, sometimes')],
  },
  'ISO-02': {
    read: 'Find where each development server gets its port. Is it fixed in the code or read from a variable, and does the server stop or move to another port when it is busy? Vite, for example, moves unless strictPort is true.',
    text: 'What happens when the port of the development server is busy?',
    options: [choice('stops', 'pass', 'It stops with an error, and I can give it another port'), choice('moves', 'fail', 'It takes another port by itself, or cannot be changed')],
  },
  'ISO-03': {
    text: 'Which database does a second working tree of this project use?',
    options: [choice('own', 'pass', 'Its own'), choice('shared', 'fail', 'The same one'), choice('one-tree', 'none', 'Only one working tree and one agent are ever used')],
  },
  'ISO-05': {
    read: 'Find every place that starts a repeated job: a schedule library, a queue, an endless timer on the server. For each one, follow the condition down to the variable that decides, and to its default. The pass needs all of them to stay off when nothing is set.',
    text: 'Do the background jobs run in every copy of the project that starts?',
    options: [choice('switched-on', 'pass', 'No, only where they are switched on'), choice('everywhere', 'fail', 'Yes, unless somebody switches them off')],
  },
  'PIPE-01': {
    read: 'Find the job that deploys and what must succeed before it. Follow make targets, package scripts and called workflows to the commands themselves.',
    text: 'Does the deploy wait for the types, the linter and the tests, and stop when one is red?',
    options: [choice('waits', 'pass', 'Yes, for all of them'), choice('skips', 'fail', 'Not for all'), choice('no-deploy', 'none', 'Nothing is deployed')],
  },
  'PIPE-02': {
    read: 'Find how the project is installed here and in CI: the lock file, whether it is kept in git, and whether the command holds to it.',
    text: 'Does one command install the project with exact versions?',
    options: [choice('exact', 'pass', 'Yes, a lock file in git holds them'), choice('loose', 'fail', 'No')],
  },
  'PIPE-03': {
    text: 'What does the protection of the branch demand before it changes?',
    options: [choice('checks', 'pass', 'A review or passed checks'), choice('nothing', 'fail', 'Neither')],
  },
  'PIPE-05': {
    text: 'Must a person approve a change of the workflows, the hooks and the test settings?',
    options: [choice('person', 'pass', 'Yes, and the agent cannot approve it'), choice('nobody', 'fail', 'No')],
  },
  'DEL-01': {
    read: 'Find what puts a new version in front of the users: a workflow, a hosting service that builds from git, or a script that somebody starts.',
    text: 'How does a new version reach the users?',
    options: [choice('from-git', 'pass', 'A service or CI builds it from git by itself'), choice('by-hand', 'fail', 'Somebody starts it from a laptop'), choice('nothing', 'none', 'Nothing is deployed')],
  },
  'DEL-02': {
    text: 'Can one command bring back the previous version, and has it been tried?',
    options: [choice('tried', 'pass', 'Yes, and it was tried with the present database'), choice('untried', 'fail', 'There is no such command, or it was never tried'), choice('nothing', 'none', 'Nothing is deployed')],
  },
  'DEL-03': {
    text: 'Has anybody brought the data back from a copy, at least once?',
    step: 'Bring the latest copy back once, into a new empty database and never over the real one, and count the rows of a table you know.',
    options: [choice('done', 'pass', 'Yes, and the data was there'), choice('open', 'fail', 'No, or there are no copies'), choice('no-data', 'none', 'There is no data worth keeping')],
  },
  'FLEET-01': {
    text: 'Does an agent work without you anywhere else: in the cloud, on a schedule, in a loop?',
    options: [choice('none', 'pass', 'No'), choice('limited', 'pass', 'Yes, always with a limit of time and of turns or money'), choice('unlimited', 'fail', 'Yes, and one has no such limits')],
  },
};
