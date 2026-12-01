package hub

import (
 "encoding/json"
 "fmt"
 "testing"
 "time"
)

func TestTimelineBucketsAndAccess(t *testing.T){
 h:=testHub(t);node(t,h,"timeline-node")
 at:=time.Now().Add(-time.Hour).UnixMilli()/60000*60000
 if _,e:=h.DB.Exec("INSERT INTO gpus VALUES(?,?,?,?,?)","timeline-node","gpu","test",at,at);e!=nil{t.Fatal(e)}
 for _,v:=range []struct{uid,name string;offset int64;sec float64}{
 {"1","alice",0,30},{"1","alice",60000,60},{"1","alice",180000,10},
 {"2","bob",0,60},{"2","bob",60000,15},{"","",0,60},
 }{if _,e:=h.DB.Exec(upsertRollup,"timeline-node","gpu","test",v.uid,v.name,60000,at+v.offset,v.sec,0,v.sec,0,0,0,0);e!=nil{t.Fatal(e)}}
 path:=fmt.Sprintf("/timeline?from=%d&to=%d",at,at+240000)
 if w:=request(h,"GET",path,nil,"","","");w.Code!=401{t.Fatal("unauthenticated",w.Code)}
 cookie,_:=login(t,h,"viewer")
 w:=request(h,"GET",path,nil,cookie,"","");if w.Code!=200{t.Fatal(w.Code,w.Body.String())}
 var result struct{Resolution int64 `json:"resolution"`; GPUs []timelineGPU `json:"gpus"`}
 if e:=json.Unmarshal(w.Body.Bytes(),&result);e!=nil{t.Fatal(e)}
 if result.Resolution!=60000||len(result.GPUs)!=1||len(result.GPUs[0].Runs)!=3{t.Fatalf("unexpected data: %+v",result)}
 runs:=result.GPUs[0].Runs
 if runs[0].Seconds!=90||runs[0].From!=at||runs[0].To!=at+120000||runs[1].From!=at+180000||runs[2].User!="bob"||runs[2].Seconds!=75{t.Fatalf("bad merge/overlap/gap: %+v",runs)}
 for _,q:=range []string{"/timeline?from=bad","/timeline?from=-1",fmt.Sprintf("/timeline?from=%d&to=%d",at,at-1),fmt.Sprintf("/timeline?from=%d&to=%d",at-32*86400000,at)}{if w:=request(h,"GET",q,nil,cookie,"","");w.Code!=400{t.Fatal(q,w.Code)}}
 w=request(h,"GET",path+"&node=missing",nil,cookie,"","");if w.Code!=200{t.Fatal(w.Code)};if e:=json.Unmarshal(w.Body.Bytes(),&result);e!=nil{t.Fatal(e)};if len(result.GPUs)!=0{t.Fatal("node filter")}
 w=request(h,"GET",fmt.Sprintf("/timeline?from=%d&to=%d",at-3*86400000,at),nil,cookie,"","");if w.Code!=200{t.Fatal(w.Body.String())};json.Unmarshal(w.Body.Bytes(),&result);if result.Resolution!=3600000{t.Fatal("long range must use hourly buckets")}
}

func TestTimelineRenameAndPartialBucket(t *testing.T){
 g:=timelineGPU{};appendTimelineRun(&g,"1","old",0,60000,180000,60);appendTimelineRun(&g,"1","new",60000,60000,90000,20)
 if len(g.Runs)!=2||g.Runs[1].To!=90000||g.Runs[1].Seconds!=20{t.Fatal(g)}
}
