"""Initializr prompt generation follows the selected display language."""
import unittest
from unittest.mock import patch

from agora.domains.playground import router
from agora.domains.playground.prompt_service import PromptService, TemplatePromptGenerator


class PromptLanguageTests(unittest.TestCase):
    def test_english_request_produces_english_prompt(self):
        service = PromptService(TemplatePromptGenerator())
        with patch.object(router, "get_prompt_service", return_value=service):
            response = router.playground_prompt(router.PromptRequest.model_validate({
                "name": "summary-helper", "description": "Summarize supplied text.",
                "tools": [], "language": "en",
            }))
        self.assertNotRegex(response["system_prompt"], "[가-힣]")
        self.assertIn("Summarize supplied text.", response["system_prompt"])

    def test_default_language_is_english_and_korean_is_explicit(self):
        self.assertEqual(router.PromptRequest().language, "en")
        with patch.object(router, "get_prompt_service", return_value=PromptService(TemplatePromptGenerator())):
            result = router.playground_prompt(router.PromptRequest(description="요약 도우미", language="ko"))
        self.assertEqual(result["language"], "ko")
        self.assertIn("## 원칙", result["system_prompt"])
        self.assertIn("선택된 도구 없음", result["system_prompt"])

    def test_invalid_language_is_rejected(self):
        from pydantic import ValidationError
        with self.assertRaises(ValidationError):
            router.PromptRequest(language="fr")

    def test_template_fallback_keeps_the_requested_language(self):
        from unittest.mock import Mock
        generator = Mock()
        generator.generate.side_effect = RuntimeError("model unavailable")
        service = PromptService(generator, fallback=TemplatePromptGenerator())
        for language, heading in [("en", "## Principles"), ("ko", "## 원칙")]:
            with self.subTest(language=language):
                result = service.generate(name="summary-helper", description="Summarize supplied text.", tools=[], language=language)
                self.assertIn(heading, result)
                self.assertEqual(generator.generate.call_args.kwargs["language"], language)

    def bedrock(self, output):
        import json
        from io import BytesIO
        from unittest.mock import Mock
        from agora.domains.playground.prompt_service import BedrockPromptGenerator
        client = Mock()
        client.invoke_model.return_value = {"body": BytesIO(json.dumps({
            "content": [{"type": "text", "text": output}],
        }).encode())}
        return BedrockPromptGenerator("model", "us-east-1", client=client), client

    def test_model_output_language_is_independent_of_input_language(self):
        import json
        for language, description, output in [
            ("en", "입력 문장을 요약하세요.", "## Role\nSummarize supplied text.\n## Principles\nUse evidence."),
            ("ko", "Summarize supplied text.", "## 역할\n입력 문장을 요약하세요.\n## 원칙\n근거를 사용하세요."),
        ]:
            with self.subTest(language=language):
                generator, client = self.bedrock(output)
                result = generator.generate(name="summary-helper", description=description, tools=[], language=language)
                self.assertEqual(result, output)
                payload = json.loads(client.invoke_model.call_args.kwargs["body"])
                self.assertIn("English" if language == "en" else "Korean", payload["system"])
                self.assertEqual(json.loads(payload["messages"][0]["content"])["description"], description)
                self.assertIn("platform and tools enforce", payload["system"])

    def test_wrong_model_language_uses_the_correct_fallback(self):
        for language, wrong, expected in [
            ("en", "## 역할\n한국어로 응답하세요.", "## Principles"),
            ("ko", "## Role\nRespond in English.", "## 원칙"),
        ]:
            with self.subTest(language=language):
                generator, _ = self.bedrock(wrong)
                service = PromptService(generator, fallback=TemplatePromptGenerator())
                result = service.generate(name="summary-helper", description="Summarize text.", tools=[], language=language)
                self.assertIn(expected, result)

    def test_untranslatable_fallback_is_not_silently_returned_as_english(self):
        from fastapi import HTTPException
        service = PromptService(TemplatePromptGenerator())
        with patch.object(router, "get_prompt_service", return_value=service):
            with self.assertRaises(HTTPException) as caught:
                router.playground_prompt(router.PromptRequest(description="이 설명을 영어로 번역해야 해요.", language="en"))
        self.assertEqual(caught.exception.status_code, 503)

    def test_proper_names_and_tool_identifiers_are_preserved(self):
        from agora.domains.playground.scaffold import ToolRef
        tool = ToolRef(name="조회도구", kind="mcp", description="Read supplied data.")
        output = "## Role — 요약봇\nSummarize data using 조회도구."
        generator, _ = self.bedrock(output)
        result = generator.generate(name="요약봇", description="요약하세요.", tools=[tool], language="en")
        self.assertEqual(result, output)
        self.assertEqual(tool.name, "조회도구")
