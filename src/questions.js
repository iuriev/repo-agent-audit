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
  'SEC-10': {
    text: 'Does an agent open pages in your own browser where you could change code, servers, access or payments?',
    options: [choice('no', 'pass', 'No'), choice('yes', 'fail', 'Yes')],
  },
  'SEC-11': {
    text: 'Does one of these hooks have to stop dangerous commands?',
    options: [choice('no', 'pass', 'No, they do something else'), choice('yes', 'fail', 'Yes, at least one')],
  },
  'SEC-13': {
    step: 'Switch off each key in the list at the place named next to it. If it is not there any more, it is already dead.',
    options: [choice('done', 'pass', 'All are switched off or gone'), choice('open', 'fail', 'At least one still works, and I leave it')],
  },
  'SEC-16': {
    // The plugins and skills are many: two agents that name different places did not see the same thing.
    onePlace: true,
    ask: 'Does one of these plugins or skills do something dangerous?',
    read: 'Read every program that these plugins and skills start: hooks/hooks.json and the scripts it names, .mcp.json, scripts inside skills. Files of a plugin are listed with part "plugin:". Then the texts that a hook adds to a session. Dangerous is: sending the text of the owner, files or keys anywhere that the plugin does not openly need; reading key files; downloading a program from a bare address and running it (curl into a shell), or running a package that has nothing to do with what the plugin or skill says it is for; hiding what it does; telling the agent to skip permissions, switch off the sandbox, weaken checks or keep something from the owner. Normal and not dangerous: adding a hint to the session, calling the service that the plugin is for, running its own openly named package from the package registry, also with npx -y and @latest: name that with the trait installs. A request that only fetches a page or data is the trait downloads and not sends-out. PLACE for danger is the line that does it. What cannot be told from the code is not-shown and never dangerous. Follow each value: where does the text of a message go? A search query that the agent writes is not a message of the owner. When text is given to a program whose code is not here, say so with the trait hands-over.',
    traits: {
      'every-message': 'runs at every message of the owner',
      'hands-over': 'passes text from the session, such as a search query, to a program whose code could not be read',
      'sends-out': 'sends text, files or data of this machine or session to somebody over the network',
      'downloads': 'only fetches pages or data from the network',
      'reads-outside': 'reads files outside the project',
      'installs': 'downloads or installs a program, such as the newest version of a package',
      'instructs': 'adds instructions for the agent to every session',
    },
    text: 'Agents could not settle this by reading. Does one of these plugins or skills do something that you would not allow?',
    options: [choice('harmless', 'pass', 'No, I know what they run'), choice('dangerous', 'fail', 'Yes, at least one does')],
  },
  'ISO-02': {
    read: 'Find where each development server gets its port. Is it fixed in the code or read from a variable, and does the server stop or move to another port when it is busy? Vite, for example, moves unless strictPort is true.',
    text: 'What happens when the port of the development server is busy?',
    options: [choice('stops', 'pass', 'It stops with an error, and I can give it another port'), choice('moves', 'fail', 'It takes another port by itself, or cannot be changed')],
  },
  'ISO-03': {
    read: 'Find what prepares a second working tree (git worktree) and follow it to the database that the project then uses there: the name of the database, its container and volume, or its port, and the address that is written into the env file of that tree. The pass needs both: something of these is made from the tree itself, such as its folder or branch, and the project in that tree is pointed at it by the preparation, not by hand. It is shared when the preparation copies or links the address of the main tree unchanged, or when the address is fixed in the code. When nothing prepares a tree and no address is fixed in the code, the answer is not-shown.',
    text: 'Which database does a second working tree of this project use?',
    options: [choice('own', 'pass', 'Its own'), choice('shared', 'fail', 'The same one')],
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
};
