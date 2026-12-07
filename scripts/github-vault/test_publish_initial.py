import importlib.util
from pathlib import Path
import unittest
from unittest.mock import patch

spec = importlib.util.spec_from_file_location('publish_initial', Path(__file__).with_name('publish-initial.py'))
publisher = importlib.util.module_from_spec(spec)
spec.loader.exec_module(publisher)


class TargetRules(unittest.TestCase):
    def setUp(self):
        r = 'repos/' + publisher.REPOSITORY
        self.repo = r
        self.answers = {r:{'id':publisher.REPO_ID,'owner':{'id':publisher.OWNER_ID},'full_name':publisher.REPOSITORY,'private':True,'visibility':'private','has_pages':False,'archived':False,'default_branch':'main'},
                        'user':{'id':publisher.OWNER_ID},r+'/collaborators?per_page=100':[{'id':publisher.OWNER_ID}],
                        r+'/invitations?per_page=100':[],r+'/git/ref/heads/main':{'object':{'sha':publisher.BASELINE}}}

    def verify(self):
        with patch.object(publisher, 'api', side_effect=lambda path:self.answers[path]):
            publisher.verify_target()

    def test_accepts_fresh_owner_only_private_target(self): self.verify()

    def test_rejects_public_or_pages(self):
        for key,value in [('private',False),('visibility','public'),('has_pages',True),('id',1),('default_branch','other')]:
            with self.subTest(key=key),patch.dict(self.answers[self.repo],{key:value}),self.assertRaises(ValueError): self.verify()

    def test_rejects_foreign_identity(self):
        self.answers['user']={'id':1}
        with self.assertRaises(ValueError): self.verify()

    def test_rejects_other_collaborators(self):
        self.answers[self.repo+'/collaborators?per_page=100'].append({'id':2})
        with self.assertRaises(ValueError): self.verify()

    def test_rejects_pending_invite(self):
        self.answers[self.repo+'/invitations?per_page=100']=[{'id':1}]
        with self.assertRaises(ValueError): self.verify()

    def test_rejects_existing_or_changed_ledger(self):
        self.answers[self.repo+'/git/ref/heads/main']={'object':{'sha':'0'*40}}
        with self.assertRaises(ValueError): self.verify()

    def test_rejects_export_in_public_project_before_read(self):
        with self.assertRaises(ValueError): publisher.load(publisher.SOURCE_TREE/'export', 1, 'not-used')


if __name__ == '__main__': unittest.main()
