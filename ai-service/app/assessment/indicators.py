"""Rubric 3, matrix B (PDF pp. 89–92). Information for review, not scoring gates."""

from dataclasses import dataclass
from types import MappingProxyType

from pydantic import AfterValidator
from typing import Annotated


@dataclass(frozen=True)
class Indicator:
    code: str
    description: str
    pages: tuple[int, ...]
    evidence: str

    @property
    def dimension(self) -> str:
        return self.code.split(".")[0]


_MATRIX = (
    Indicator("D1.1", "Giải thích nội dung nghiên cứu khớp với khóa luận.", (89,),
              "E1: lời giải thích. E3: đoạn khóa luận tương ứng để đối chiếu."),
    Indicator("D1.2", "Nhất quán giữa các lượt về cùng nội dung khóa luận.", (89,),
              "E1: ít nhất hai lượt sinh viên nhắc cùng nội dung để so sánh."),
    Indicator("D1.3", "Các yếu tố cốt lõi sinh viên tự nêu so với danh mục.", (89, 90),
              "E3: danh mục lập từ khóa luận trước khi chấm, khóa phiên bản (tr. 146). E1 và E4: nguồn từng yếu tố."),
    Indicator("D2.1", "Nêu tuyên bố, quan điểm hoặc quyết định học thuật xác định được.", (90,),
              "E1: mệnh đề tuyên bố. E4: nguồn đóng góp."),
    Indicator("D2.2", "Có lý lẽ nối căn cứ với tuyên bố.", (90,),
              "E1: cặp tuyên bố và lý lẽ cùng lượt hoặc liền kề. Tính đúng của căn cứ thuộc D3."),
    Indicator("D2.3", "Các bước lập luận hợp lý, không tự mâu thuẫn.", (90,),
              "E1: trình tự các bước trong một lập luận, cùng lượt hoặc liền kề."),
    Indicator("D3.1", "Nêu căn cứ cụ thể hỗ trợ tuyên bố.", (90, 91),
              "E1: gắn tuyên bố với số liệu/kết quả, dữ kiện/tiêu chuẩn thiết kế, tài liệu/lý thuyết "
              "hoặc ví dụ/sản phẩm/dữ liệu tự thực hiện. E4: nguồn đóng góp."),
    Indicator("D3.2", "Căn cứ liên quan trực tiếp tới tuyên bố.", (91,),
              "E1: cặp căn cứ và tuyên bố để xét mức liên quan."),
    Indicator("D3.3", "Phạm vi tuyên bố tương xứng với căn cứ.", (91,),
              "E1: tuyên bố và căn cứ. E3: mẫu, điều kiện và phạm vi."),
    Indicator("D3.4", "Căn cứ truy được về khóa luận hoặc nguồn truy xuất.", (91,),
              "E1 và E3: phân biệt khớp, mâu thuẫn, không tìm thấy trong khóa luận dù được nêu "
              "là thuộc khóa luận (chuyển giảng viên), hoặc ngoài phạm vi đối chiếu."),
    Indicator("D4.1", "Giải quyết đúng trọng tâm và đủ các phần của câu hỏi.", (91,),
              "E1: cặp hỏi đáp. E2: loại câu hỏi."),
    Indicator("D4.2", "Làm rõ đúng điểm hoặc nêu rõ điều chưa biết.", (91,),
              "E2: yêu cầu làm rõ. E1: phản hồi ngay sau đó."),
    Indicator("D4.3", "Phản hồi trực tiếp điểm chất vấn.", (92,),
              "E2: chất vấn. E1: điều chỉnh có lý do hoặc giữ lập trường có lý do và căn cứ."),
    Indicator("D5.1", "Nêu giới hạn, giả định hoặc điểm yếu cụ thể của công trình.", (92,),
              "E1: phát biểu. E3: mẫu, phương pháp, phạm vi. E4: nguồn đóng góp."),
    Indicator("D5.2", "Giải thích ảnh hưởng của giới hạn tới kết quả, kết luận hoặc diễn giải.", (92,),
              "E1: giới hạn và giải thích tác động."),
    Indicator("D5.3", "Nêu phương án thay thế hoặc hướng cải thiện liên quan đến giới hạn.", (92,),
              "E1: phương án, không đòi chứng minh đã khắc phục. E4: nguồn đóng góp."),
    Indicator("D5.4", "Định vị công trình trong bối cảnh tài liệu hoặc lĩnh vực.", (92,),
              "E1: phát biểu định vị. E3: tài liệu trong khóa luận để đối chiếu."),
)
INDICATORS = MappingProxyType({item.code: item for item in _MATRIX})


def _known_indicator(code: str) -> str:
    if code not in INDICATORS:
        raise ValueError(f"Unknown Rubric 3 indicator: {code}")
    return code


IndicatorCode = Annotated[str, AfterValidator(_known_indicator)]
