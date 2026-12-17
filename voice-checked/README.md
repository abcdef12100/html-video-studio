# Tạo voice tiếng Việt và kiểm lời

Bản thử dùng VieNeu Nano INT8, giọng Minh Quân, 24 kHz. Đầu ra gồm WAV, MP3, báo cáo từng đoạn và trạng thái. Mỗi lần chạy tạo một thư mục mới để tách riêng bản cần nghe lại. Bản này chạy độc lập, chưa thay phần đọc thoại trong video trên GitHub.

## Cài một lần trên Linux x86-64

Máy thử dùng Python 3.12, CPU Intel có VNNI và hai luồng. Cần mạng cho lần cài và tải mô hình. Các mô hình không nằm trong ZIP. Để nguyên bộ nhớ đệm Hugging Face vì thư mục nano-int8 có liên kết đến các tệp gốc.

```sh
python3.12 -m venv .venv
. .venv/bin/activate
python -m pip install -r requirements.txt
python build_int8.py
python get_models.py
export HF_HUB_OFFLINE=1
python -m unittest test_voice
```

## Tạo giọng

Chạy từ thư mục chứa voice.py. Tệp yêu cầu nhận trường text hoặc mảng scenes. Mỗi cảnh gồm text, có thể thêm id và pause theo giây. Nên viết số và chữ viết tắt theo cách muốn đọc. Mẫu bản tin đã chọn giọng Minh Quân. Dùng giọng có sẵn trong Nano. Lệnh trả mã khác 0 nếu tên giọng không hỗ trợ.

```sh
python voice.py --request vieneu-worker/sample.json --output outputs/news
python scenes.py --script script.json --out outputs/video
```

Đọc tệp status.json trong thư mục đầu ra của lệnh vừa chạy. Chỉ lấy file khi lệnh trả mã 0 và status là completed. Đường dẫn nằm trong folder, tên tệp nằm ở wav và mp3. Trạng thái needs_review và mã 2 nghĩa là có điểm chưa khớp. Mở review.mp3 và report.json để kiểm tra. Lỗi phần mềm trả mã khác 0. Không chạy đồng thời hai lệnh với cùng một thư mục đầu ra.

## Cách kiểm tra

- Mỗi cảnh thử sáu bước, giữ tốc độ đọc gốc. Nếu chép lại chưa khớp, đổi seed và có thể giảm nhẹ tốc độ ở lượt sau. Mặc định tối đa ba lượt. Thêm --attempts 5 để thử cả tám bước. Với bản tin ngắn, chương trình thử đọc toàn bài trước. Nếu vẫn lệch, phần dài được chia tại điểm ngắt để kiểm lại.
- Zipformer 30M chép lại âm thanh cục bộ. Phép so sánh bỏ dấu câu và chữ hoa, giữ dấu tiếng Việt và thứ tự từ. Cụm “ba D” được đối chiếu với “ba đê”. Mục raw lưu khác biệt trước quy đổi.
- pauses.json chỉ định cách ngắt câu và seed cho một số dòng mẫu, gắn với mã băm của lời gốc. Khi sửa lời, quy tắc cũ không còn áp dụng. Không cho đổi từ trong gợi ý ngắt câu.
- Riêng tên Cardiff, nếu đoạn chỉ lệch một tên riêng, Whisper Small kiểm tra lại độc lập. Tên phải trùng và khớp hai từ trước, một từ sau. Không đưa bản gốc cho bộ nhận dạng. Chỉ dùng kết quả Whisper để kiểm tên. Giữ cả hai bản chép trong báo cáo. Nếu không đủ bằng chứng, cần nghe lại.
- Báo cáo ghi start_sample và frames để định vị từng đoạn. Chia cho sample_rate để ra giây. Mỗi lần có thay đổi, kiểm lại tệp MP3 đã ghép. Xem mp3_check để biết kết quả. Kiểm tra tự động không bảo đảm phát âm tuyệt đối hoặc ngữ điệu tự nhiên.
- Bộ nhớ đệm verified-cache giữ WAV từng đoạn đạt và kết quả đối chiếu. Khi tệp hoặc cấu hình thay đổi, chương trình kiểm tra mã băm trước khi dùng lại. Đoạn chưa đạt không được lưu vào bộ nhớ đệm. Nếu tệp MP3 cuối còn lệch, chương trình yêu cầu nghe lại dù từng cảnh đã đạt. Thời gian elapsed trong báo cáo gồm đọc cấu hình, nạp mô hình khi cần, tạo giọng, kiểm lời và xuất file. Không gồm cài đặt, tải mô hình hoặc khởi động trình thông dịch.
- Phần mềm xử lý cục bộ và lưu lời đọc, bản chép cùng âm thanh trên máy. Không đưa thư mục kết quả hay bộ nhớ đệm có nội dung riêng tư lên kho công khai.
