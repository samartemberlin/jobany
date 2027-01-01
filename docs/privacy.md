# Privacy

Jobany is open source code that a person runs for their own job search, in their own private GitHub repository. There is no
Jobany server, and the people who write the code receive no data.

**Google Drive.** Jobany asks for one permission, `drive.file`: it can create files in your Drive and can open only the files
it created or that you opened with it. It uses this to make a folder for each job, with the job posting and a review of it.
It deletes nothing.

**Where your sign-in is kept.** The token Google gives after you press "Allow" is stored as a secret in your own GitHub
repository. It is used only to reach Google Drive.

**Who else gets your Google data.** Nobody. Jobany doesn't sell or share it, show ads, or use it to train AI models.

**Stopping.** Remove Jobany at [myaccount.google.com/connections](https://myaccount.google.com/connections). The files it
made stay in your Drive, and you can delete them yourself.

**Questions.** Open an issue at [github.com/samartemberlin/jobany](https://github.com/samartemberlin/jobany/issues), without
personal details.
