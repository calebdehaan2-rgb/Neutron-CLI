# Neutron CLI

Neutron CLI is a local-first coding and creative agent that runs in a terminal and connects to Ollama. The CLI source is separate from Neutron's web app and has no web server or browser UI.

## Requirements

- Node.js 18 or newer
- Ollama running locally

Pull the default model and start Neutron:

```sh
ollama pull qwen3.5:4b
node src/cli.js
```

You can also run `npm start` from this folder. Set `OLLAMA_MODEL` or `OLLAMA_HOST` to use a different local model or Ollama address.

## Commands

```text
/repo <full-path>                 Set the project directory the tools can access
/repo                              Show the current project directory
/model <ollama_model>              Switch the Ollama model for this session
/model                             Show the current model
/tools                             List tools and their enabled state
/tools <tool> enabled              Enable one tool
/tools <tool> disabled             Disable one tool
/clear                             Clear this terminal session's chat context
/help                              Show commands
/exit                              Quit Neutron
```

The default tools are `create_file`, `edit_file`, `delete_file`, `find_file`, `search_web`, `plan_steps`, `shell`, and `ask_user`. File operations stay within the selected repository. Neutron asks before deleting files or running shell commands. `/model` changes the active Ollama model for the current CLI session; it does not download models.

On Windows, shell tool commands use PowerShell syntax. File paths passed to file tools must be relative to the selected repository; Neutron supplies the repository path automatically. Use `create_file` for a new file and `edit_file` for an existing file.

## Model distribution

Neutron uses Ollama to download and run models; model weights are not bundled in this source package. The [official Qwen3.5-4B model card](https://huggingface.co/Qwen/Qwen3.5-4B) identifies the model as Apache-2.0 licensed. Apache-2.0 generally permits modified and redistributed versions if you follow its notice and license requirements. If you publish a fine-tune, include the upstream license and notices, identify your changes, and verify that the fine-tuning data may be used and redistributed for that purpose. An adapter can be published separately from the base weights; merged weights should include the required upstream notices and license materials. See the [Apache License 2.0](https://www.apache.org/licenses/LICENSE-2.0).

## License

The Neutron CLI source code is licensed under the MIT License. Model licenses and training-data rights are separate from the CLI's source license.
