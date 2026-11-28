"""Exercise the real declarative MCP tool interface without loading ComfyUI or GPU."""
import ast
import pathlib
import unittest
ROOT = pathlib.Path(__file__).resolve().parents[1]
SOURCE = ROOT / 'vendor' / 'ComfyArt@2f7de453' / 'api' / 'mcp_tools' / 'canvas.py'
def read_specs():
    tree = ast.parse(SOURCE.read_text(encoding='utf-8'))
    value = next(n.value for n in tree.body if isinstance(n, ast.AnnAssign) and isinstance(n.target, ast.Name) and n.target.id == 'SPECS')
    def tool(description, properties, required=(), **relay):
        return {'description': description, 'properties': properties, 'required': required, 'relay': relay}
    env = {'__builtins__': {}, '_tool': tool, '_ID': {'type': 'string'}}
    return {k.value: eval(compile(ast.Expression(v), str(SOURCE), 'eval'), env) for k, v in zip(value.keys, value.values) if isinstance(k, ast.Constant) and k.value in {'generator', 'custom_workflow'}}
class McpWorkbenchContract(unittest.TestCase):
    def test_generator_proposes_without_generation_or_hidden_apply(self):
        specs = read_specs()
        self.assertIn('generator', specs, 'The selected card has no AI proposal/control interface')
        actions = specs['generator']['properties']['action']['enum']
        self.assertIn('read', actions)
        self.assertIn('propose_prompt', actions)
        self.assertNotIn('generate', actions)
        self.assertNotIn('apply', actions)
        self.assertIn('source_prompt', specs['generator']['properties'])
    def test_workflow_can_read_and_propose_a_separate_copy(self):
        spec = read_specs()['custom_workflow']
        actions = spec['properties']['action']['enum']
        for action in ('read', 'propose', 'read_draft', 'list_drafts'):
            self.assertIn(action, actions, 'Chat cannot inspect and propose an editable workflow')
        for field in ('target_id', 'source_hash', 'draft_id'):
            self.assertIn(field, spec['properties'])
        self.assertNotIn('apply', actions, 'UI confirmation must not be an automatic model tool action')
if __name__ == '__main__':
    unittest.main()
